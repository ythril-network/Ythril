/**
 * A star snapshot of one space answers exactly what the space's stored triple index holds (Q-961, slice S1; contract rows 2, 3, 4 and 6:
 * `server/src/rdf/star/snapshot.ts`).
 *
 * ## The rules
 *
 * 1. **Posting lists and forward lists.** For every (predicate, object) of `rdf_quads`, the snapshot's subject bitmap holds the subjects a
 *    direct query of `rdf_quads` finds, and for every (subject, predicate) its forward list holds the objects, sorted, each once.
 * 2. **Value columns.** For every predicate with numeric or temporal literal objects, a range of its column holds the subjects a filtered
 *    scan of the rows finds; a temporal value written without a timezone is never in the zoned column and always in the column kept apart
 *    for it (the comparison of such a value with a zoned bound is not decided by its digits alone).
 * 3. **Two rights layers (the forgettable guard).** A statement only file records state (`nK = 0`, `nF > 0`) is absent from a read without
 *    the files right, in the posting lists, the forward lists and the value columns alike, and present in a read with it.
 * 4. **What it was loaded from.** The snapshot names the build id and the write counter (`seq`) of the state row it read; a state with no
 *    counter gives `null`, never a number.
 * 5. **Paging.** A load over more rows than one page reads `rdf_quads` in pages by `_id` (one find per page, never one unbounded find) and
 *    reads every row exactly once.
 *
 * The expected answers are read here straight from `rdf_quads` and `rdf_terms`, and the literals are parsed here from their stored keys,
 * so the snapshot is never compared with itself.
 *
 * ## Seen red
 *
 * On d5192c4f6 (no engine): every case fails at the import of `server/dist/rdf/star/limits.js` (ERR_MODULE_NOT_FOUND).
 *
 * S13b1 (the write overlay, `overlay.ts`, and its view, `view.ts`): after each of a seeded sequence of writes over subjects and terms the
 * snapshot holds (three statements moved from K to F, then statements dropped, objects swapped, statements copied), the view answers every
 * read as a fresh load at that counter, for both readers; a view taken at a counter answers the same after later writes, and an evaluation
 * that waits while a write lands answers its own counter; an ordered slice after a write to its ORDER BY predicate walks no rank column and
 * answers as a fresh load; a gap, a subject and a term the snapshot lacks close the overlay until the next load. On 9277ad55b each fails at
 * `rdf/star/overlay.js holds the write overlay (StarOverlay)`.
 *
 * S13b2 (new subjects and terms): the gap case narrowed (a new subject or term keeps the overlay open, the subject numbered past the
 * base's, the term in the view's dictionary) fails on 25e570e03 at `a subject the snapshot lacks keeps the overlay open: closed`; seeded
 * writes of 1 to 50 new records each (new subjects, classes, numbers, times, tags and xsd:string twins of base labels, file records among
 * them), after which the view answers every read, names, twins and values as a fresh load and counts the new subjects, fail at `the
 * overlay has a view at 35: closed`; a snapshot, a view, their dictionaries and the overlay printed by `util.inspect` as one line under
 * 500 characters fails at `the snapshot prints as one line under 500 characters (15744)`.
 *
 * S13c (a load that writes land under, design s13 §3e case 9): a load whose pages writes land between (new records, changed values, a
 * deleted record, a new term) is accepted at the counter it read after its last page, offers no view below it, and its view there and at
 * a later counter answers every read as a quiet load; on 5d355e083 it fails at `the load called its betweenPages hook after each page (0
 * calls for 6 writes)` (no such option: the writes never land under the load). A window with a counter no apply named, a swap under the
 * load and a counter that appeared are refused: on 5d355e083 at `Missing expected rejection (SnapshotMoved): a window with a gap is
 * refused` (the same missing hook). A load of one predicate of 200 000 rows holds the event loop at most {@link LOOP_DELAY_BOUND_MS} ms
 * at a time: on 5d355e083 at `the event loop was held at most 50 ms at a time during the load (73.6 ms)`.
 *
 * S13d (the in-memory fold, design s13 §3e cases 6 and 10): past {@link FOLD_PAST} changed statements a fold is due, and the folded
 * snapshot answers every read as a fresh load at its counter, keeps the numbers the overlay gave new subjects, shares the lists of every
 * predicate no change touched and rebuilds the others; a view taken before the swap answers the same after it; reads during a fold are
 * the old snapshot's and its overlay's, a write during it reaches the new overlay, and a counter below the folded snapshot's has no view.
 * A fold is admitted before its first step; one over either limit is refused with nothing built, the overlay serving on; the overlay's
 * bytes count in the cache's. After a fold of a write to the ORDER BY predicate the rank column is walked again. On 7886be650 these three
 * fail at `rdf/star/fold.js says when an overlay is folded (foldDue)`. A load of a space of 1.3 M statements (LUBM 10's size) holds the
 * event loop at most {@link LOOP_DELAY_BOUND_MS} ms at a time: on 7886be650 at `the event loop was held at most 50 ms at a time during
 * the load (97.1 ms)`.
 *
 * S13d2 (a LUBM 10 load's spikes traced): no module of `rdf/star` fills a typed array from an iterator in one go (`Uint32Array.from(sids.keys())`
 * held the event loop 55.7 ms during a load, 120 of its 147 profile samples in `listsFromOrdered`). On 65c1b0efc it fails at `a typed array
 * filled from an iterator in one go: server/src/rdf/star/snapshot.ts:269: const ids = Uint32Array.from(values.keys()).sort();` and three
 * sites more (748, 789, 810).
 *
 * S13d3 (the engine's delay, the collector's apart): the two load cases measure with `loopHeldByEngine` (`_star-path.mjs`), which leaves
 * out the part of each event-loop delay that a garbage-collector pause covers and prints the largest pause beside it; with
 * `monitorEventLoopDelay` the 1.3 M-statement case failed on a loaded host for collector pauses alone (54.8, 75.1, 75.6 ms on b3c4ecc69).
 * A control holds one load step 60 ms with a busy loop and expects an engine delay over the bound, so the measurement still sees an
 * engine step that blocks; on b3c4ecc69 it fails at `the star helpers measure how long the engine held the event loop (loopHeldByEngine)`.
 *
 * S13d4 (the engine's delay, the not-running time apart): with all 16 host CPUs booked the 1.3 M-statement case still saw 60.9 and
 * 60.0 ms of "engine" delay on b250d52bd (101.2 ms on its red run here), while CPU-profiled runs found no engine step over 19 ms: the
 * process waited for a CPU. `loopHeldByEngine` now counts of each delay at most the main thread's own CPU time over it
 * (`process.threadCpuUsage`) and prints the largest stall left out as not running. A second control sleeps one load step 60 ms with
 * `Atomics.wait`, no CPU spent, and expects no engine delay over the bound; on b250d52bd it fails at `a 60 ms stall that spends no CPU
 * is not counted as engine delay (largest engine delay 62.0 ms, ...)`. The busy-loop control now spins on CPU time, and on b250d52bd
 * fails at `the measurement reports the largest stall it left out as not running (notRunningMs)`.
 *
 * S13d5 (the step named): a CPU-profiled run of the 1.3 M-statement case with all host CPUs booked caught a 66.9 ms delay, 65.0 ms of it
 * the main thread's CPU, inside the dictionary's placing: 36.3 ms of self time in `DictionaryBuilder`'s table (copies of its byte, id
 * and kind arrays and the fill of its key slots, all at once) and 21.4 ms in the first chunk of placing, run before the first pause.
 * A case builds a dictionary of {@link DICTIONARY_SCALE} times that case's terms, so the one-go table stands well past the bound on an
 * idle runner too, and expects its placing to hold the event loop at most {@link LOOP_DELAY_BOUND_MS} ms of the engine's CPU at a time.
 *
 * S13d6 (the store's replies bounded): a CPU-profiled run of the 1.3 M-statement case with all host CPUs booked caught a 122.3 ms stretch
 * of main-thread CPU, no collector pause in it and no star frame: the driver decoding one reply of 2 000 rows of `rdf_quads` during
 * `eachPageByRawId`, once for the command-monitoring event the spec's doors ask for and once for the cursor. A case reads that space's
 * rows through the reader alone and expects every reply to take at most {@link REPLY_CPU_BOUND_MS} ms of the main thread's CPU, collector pauses left out, and the
 * engine to hold the event loop at most {@link LOOP_DELAY_BOUND_MS} ms at a time.
 *
 * S13d7 (the collector's CPU and a stall in one delay): Full run 48998900651 failed S13d6 at 56.4 ms of "engine" delay, with a 75.8 ms
 * collector pause and 94.8 ms of not running beside it, while no reply of the read took over 22.8 ms of CPU outside a pause. Of a
 * delay, the main thread's CPU counted the collector's own CPU and the wall clock less the pauses counted the stall, so the smaller of
 * the two was still neither the engine's. A control runs a full collection of a grown heap (over twice the bound of the main thread's
 * CPU) and a {@link BLOCKED_STEP_MS} ms stall in one load step, and expects no engine delay over the bound; the busy-loop control of
 * S13d3 still expects one, and the stall control of S13d4 none.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-snapshot-answers-as-its-stored-index-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { landAll, followUntilReady, entityDoc, edgeDoc, findsOn } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';

const skip = await mongoSkipReason();
const S = 'q961-snap';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'long', 'int', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger',
  'nonPositiveInteger', 'negativeInteger', 'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte'].map(t => XSD + t));
const TEMPORAL = new Set(['date', 'dateTime', 'dateTimeStamp'].map(t => XSD + t));
const PAGE = 37;
/** S13c: the space with one large predicate, its size, and the longest the event loop may be held while its load builds the lists. */
const BIG = 'q961-snap-big';
const BIG_RECORDS = 1_000;
const BIG_PER_RECORD = 200;
const BIG_OBJECTS = 800;
const BIG_BATCH = 100;
/** A slice of list building (a few ms) plus the slack of a loaded test machine: far below the unsliced build of 200 000 rows. */
const LOOP_DELAY_BOUND_MS = 50;
/** S13d: a space of LUBM 10's size (1.3 M statements), whose load holds the event loop at most {@link LOOP_DELAY_BOUND_MS} ms at a time. */
const HUGE = 'q961-snap-huge';
const HUGE_SUBJECTS = 260_000;
const HUGE_PER_SUBJECT = 5;
const HUGE_INSERT_ROWS = 20_000;
/** S13d3: how long the control's load step blocks the event loop, past {@link LOOP_DELAY_BOUND_MS}, so the measurement must see it. */
const BLOCKED_STEP_MS = 60;
/**
 * S13d6: the most main-thread CPU one reply of the page reader may take, its decode for command monitoring and for the cursor both: a
 * quarter of {@link LOOP_DELAY_BOUND_MS}, since a host with all its CPUs booked stretched one reply of 2 000 rows to 122.3 ms of CPU.
 */
const REPLY_CPU_BOUND_MS = LOOP_DELAY_BOUND_MS / 4;
/** S13h1: the share of the page reader's replies held to {@link REPLY_CPU_BOUND_MS}; the largest is held to {@link LOOP_DELAY_BOUND_MS}. */
const REPLY_PERCENTILE = 0.99;
/** S13d: the changed statements past which an overlay is folded (design s13 §3c, `fold.ts`). */
const FOLD_PAST = 8_192;
let d, cache, snap, rows, keyOf;

/** A seeded generator (mulberry32). */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The literal a stored key stands for, or null for an IRI or a triple term. */
function literalOf(key) {
  if (!key.startsWith('L')) return null;
  const [value, datatype] = JSON.parse(key.slice(1));
  return { value, datatype };
}

/** The epoch milliseconds of a temporal literal, and whether its text carries a timezone. Parsed here from the text, not by the server. */
function timeOf({ value, datatype }) {
  const zone = /(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const bare = zone ? value.slice(0, -zone[1].length) : value;
  const text = datatype === `${XSD}date` ? `${bare}T00:00:00` : bare;
  return { ms: Date.parse(`${text}${zone ? zone[1] : 'Z'}`), zoned: zone !== null };
}

/** The file record's stored shape. */
const file = (path, size) => ({ _id: path, spaceId: S, path, sizeBytes: size, sha256: 'cd'.repeat(32), createdAt: '2026-03-04T05:06:07.000Z',
  updatedAt: '2026-03-04T05:06:07.000Z', tags: [], seq: 1 });

/** The created stamp of entity `i`: zoned, zoned with an offset, a dateTime without a zone, or a date without one. */
function stampOf(i) {
  const day = String(1 + (i % 27)).padStart(2, '0');
  switch (i % 4) {
    case 0: return `2026-02-${day}T10:00:00.000Z`;
    case 1: return `2026-02-${day}T10:00:00+05:30`;
    case 2: return `2026-02-${day}T10:00:00`;
    default: return `2026-02-${day}`;
  }
}

/** The rows of `rdf_quads` a reader with (`files`) or without the files right reads. */
const readable = (files) => rows.filter(r => r.nK > 0 || (files && r.nF > 0));

describe('a star snapshot answers as its stored index', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-snap', spaces: [{ id: S, meta: rdfMeta(S) }, { id: BIG, meta: rdfMeta(BIG) }, { id: HUGE, meta: rdfMeta(HUGE) }], monitorCommands: true });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    const docs = [];
    for (let i = 0; i < 60; i++) {
      const stamp = stampOf(i);
      docs.push(['entities', entityDoc(S, `e${i}`, `Thing ${i}`, i % 3 === 0 ? 'person' : 'product',
        { weight: (i % 9) * 1.5, rank: i % 11 }, { createdAt: stamp, updatedAt: stamp })]);
    }
    for (let i = 0; i < 40; i++) docs.push(['edges', edgeDoc(S, `g${i}`, `e${i}`, `e${(i * 7) % 60}`, i % 2 ? 'knows' : 'likes')]);
    for (let i = 0; i < 6; i++) docs.push(['files', file(`docs/f${i}.txt`, 100 + i * 10)]);
    await landAll(d, S, docs);
    await followUntilReady(d, S);
    // A whole rebuild, so the state row carries a build id.
    const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await rebuildModule();
    const build = await beginTripleIndexBuild(S);
    assert.ok(build, 'the build row was free');
    await fillTripleIndexBuild(build);
    await swapTripleIndexBuild(build);
    await followUntilReady(d, S);

    rows = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const terms = await d.col(`${S}_rdf_terms`).find({ _id: { $gte: 0 } }).toArray();
    const keys = new Map(terms.map(t => [t._id, t.v ?? t.k]));
    keyOf = (id) => keys.get(id) ?? assert.fail(`term ${id} is in no dictionary row`);
    assert.ok(rows.length > PAGE * 5, `the seed has ${rows.length} rows, more than five pages of ${PAGE}`);
    assert.ok(rows.some(r => r.nK === 0 && r.nF > 0), 'the seed has statements only file records state');

    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    cache = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
  });
  after(async () => { await d?.close(); });

  it('paging: a load over many pages reads rdf_quads one find per page and every row exactly once', async () => {
    const commands = await d.door.commandsDuring(async () => { snap = await cache.load(S, { pageRows: PAGE }); });
    const finds = findsOn(commands, `${S}_rdf_quads`).length;
    assert.ok(finds >= Math.ceil(rows.length / PAGE), `${finds} finds of rdf_quads for ${rows.length} rows in pages of ${PAGE}: a page holds more than ${PAGE} rows`);
    assert.equal(commands.filter(c => c.startsWith('getMore ')).length, 0, 'no page is read past its first batch (a find without a bound would be)');
    assert.equal(snap.rowsRead, rows.length, 'every row is read exactly once');
    assert.equal(snap.statements(true), rows.length, 'the snapshot holds every row once');
  });

  it('every (predicate, object) posting list holds the subjects rdf_quads gives, with and without the files right', () => {
    for (const files of [false, true]) {
      const read = snap.read(files);
      const want = new Map();
      for (const r of readable(files)) {
        const k = `${r.p} ${r.o}`;
        if (!want.has(k)) want.set(k, []);
        want.get(k).push(r.s);
      }
      assert.ok(want.size > 50, `the seed has ${want.size} (predicate, object) pairs`);
      for (const [k, subjects] of want) {
        const [p, o] = k.split(' ').map(Number);
        const have = [...read.subjects(p, o)].map(sid => snap.termOf(sid)).sort((a, b) => a - b);
        assert.deepEqual(have, subjects.sort((a, b) => a - b), `files=${files}: the subjects of (${keyOf(p)}, ${keyOf(o)})`);
      }
    }
  });

  it('every forward list holds the objects rdf_quads gives, sorted, each once', () => {
    for (const files of [false, true]) {
      const read = snap.read(files);
      const want = new Map();
      for (const r of readable(files)) {
        const k = `${r.s} ${r.p}`;
        if (!want.has(k)) want.set(k, []);
        want.get(k).push(r.o);
      }
      for (const [k, objects] of want) {
        const [s, p] = k.split(' ').map(Number);
        const sid = snap.sidOf(s);
        assert.ok(sid >= 0, `subject ${keyOf(s)} has a dense number`);
        assert.deepEqual([...read.objects(sid, p)], objects.sort((a, b) => a - b), `files=${files}: the objects of (${keyOf(s)}, ${keyOf(p)})`);
      }
    }
  });

  it('a range of a value column holds the subjects a filtered scan finds; a value without a timezone is kept apart', () => {
    const rand = seeded(4961);
    let numericSeen = 0;
    let bareSeen = 0;
    for (const files of [false, true]) {
      const read = snap.read(files);
      const byPredicate = new Map();
      for (const r of readable(files)) {
        const lit = literalOf(keyOf(r.o));
        if (lit === null || !(NUMERIC.has(lit.datatype) || TEMPORAL.has(lit.datatype))) continue;
        if (!byPredicate.has(r.p)) byPredicate.set(r.p, []);
        byPredicate.get(r.p).push({ s: r.s, lit });
      }
      for (const [p, entries] of byPredicate) {
        const numeric = entries.filter(e => NUMERIC.has(e.lit.datatype)).map(e => ({ s: e.s, v: Number(e.lit.value) }));
        const temporal = entries.filter(e => TEMPORAL.has(e.lit.datatype)).map(e => ({ s: e.s, ...timeOf(e.lit) }));
        const between = (list, lo, hi) => [...new Set(list.filter(e => e.v >= lo && e.v <= hi).map(e => e.s))].sort((a, b) => a - b);
        const terms = (bm) => [...bm].map(sid => snap.termOf(sid)).sort((a, b) => a - b);
        if (numeric.length > 0) {
          numericSeen++;
          const column = read.numeric(p);
          assert.ok(column, `files=${files}: ${keyOf(p)} has a numeric column`);
          const values = numeric.map(e => e.v);
          for (let i = 0; i < 25; i++) {
            const lo = Math.min(...values) - 1 + rand() * (Math.max(...values) - Math.min(...values) + 2);
            const hi = lo + rand() * (Math.max(...values) - Math.min(...values) + 1);
            assert.deepEqual(terms(column.between(lo, hi)), between(numeric, lo, hi), `files=${files}: ${keyOf(p)} in [${lo}, ${hi}]`);
          }
          const [v0] = values;
          assert.deepEqual(terms(column.between(v0, v0)), between(numeric, v0, v0), `files=${files}: ${keyOf(p)} at exactly ${v0}`);
        }
        if (temporal.length > 0) {
          const column = read.temporal(p);
          assert.ok(column, `files=${files}: ${keyOf(p)} has a temporal column`);
          const zoned = temporal.filter(e => e.zoned).map(e => ({ s: e.s, v: e.ms }));
          const bare = temporal.filter(e => !e.zoned).map(e => ({ s: e.s, v: e.ms }));
          bareSeen += bare.length;
          const all = temporal.map(e => e.ms);
          for (let i = 0; i < 25; i++) {
            const lo = Math.min(...all) - 86_400_000 + rand() * (Math.max(...all) - Math.min(...all) + 2 * 86_400_000);
            const hi = lo + rand() * 10 * 86_400_000;
            assert.deepEqual(terms(column.zoned.between(lo, hi)), between(zoned, lo, hi), `files=${files}: ${keyOf(p)} zoned in a range`);
            assert.deepEqual(terms(column.unzoned.between(lo, hi)), between(bare, lo, hi), `files=${files}: ${keyOf(p)} without a zone in a range`);
          }
        }
      }
    }
    assert.ok(numericSeen > 0, 'the seed has numeric columns');
    assert.ok(bareSeen > 0, 'the seed has temporal values without a timezone');
  });

  it('a statement only file records state is absent without the files right and present with it', () => {
    const fileOnly = rows.filter(r => r.nK === 0 && r.nF > 0);
    const sized = fileOnly.find(r => NUMERIC.has(literalOf(keyOf(r.o))?.datatype));
    assert.ok(sized, 'a file-only statement has a numeric object (a file size)');
    const without = snap.read(false);
    const withFiles = snap.read(true);
    for (const r of fileOnly) {
      const sid = snap.sidOf(r.s);
      assert.ok(sid >= 0, `the file subject ${keyOf(r.s)} has a dense number`);
      assert.equal(without.subjects(r.p, r.o).has(sid), false, `without the files right: (${keyOf(r.s)}, ${keyOf(r.p)}, ${keyOf(r.o)}) is not in the posting list`);
      assert.equal([...without.objects(sid, r.p)].includes(r.o), false, 'nor in the forward list');
      assert.equal(withFiles.subjects(r.p, r.o).has(sid), true, `with the files right: (${keyOf(r.s)}, ${keyOf(r.p)}, ${keyOf(r.o)}) is in the posting list`);
      assert.equal([...withFiles.objects(sid, r.p)].includes(r.o), true, 'and in the forward list');
    }
    const v = Number(literalOf(keyOf(sized.o)).value);
    const sid = snap.sidOf(sized.s);
    assert.equal(without.numeric(sized.p)?.between(v, v).has(sid) ?? false, false, 'the file size is not in the numeric column without the files right');
    assert.equal(withFiles.numeric(sized.p).between(v, v).has(sid), true, 'and is with it');
  });

  it('the snapshot names the build id and the write counter of the state it read', async () => {
    const state = await d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    assert.match(state.buildId, /^[0-9a-f]{16}$/);
    assert.equal(snap.buildId, state.buildId, 'the build id it was loaded from');
    // S2: the counter is the state row's `writes` (bundle-378, Q-976 S2), which every apply, swap and stale mark raises.
    assert.equal(typeof state.writes, 'number', 'the state carries the write counter');
    assert.equal(snap.seq, state.writes, 'the snapshot names the write counter it was loaded at');
    // A counter set to a value no load could make up.
    await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { writes: 999_999 } });
    try {
      cache.drop(S);
      const again = await cache.load(S, { pageRows: 5_000 });
      assert.equal(again.seq, 999_999, 'the counter of the state it read');
      assert.equal(again.buildId, state.buildId);
      // A state without a counter (written before bundle-378) reads as null, never as a number.
      await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $unset: { writes: '' } });
      cache.drop(S);
      assert.equal((await cache.load(S, { pageRows: 5_000 })).seq, null, 'no counter reads as null, never as a number');
    } finally {
      await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { writes: state.writes } });
    }
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // S13b1: the snapshot plus an overlay of the writes after it (`overlay.ts`, `view.ts`).

  /** The overlay this spec feeds from the index's applies, or `null`. */
  let fed = null;
  const listening = (async () => {
    const applied = await import('../../server/dist/rdf/triple-index/applied.js');
    applied.onTripleIndexApplied((event) => { if (event.spaceId === S) fed?.ingest(event); });
  })();
  /** A fresh load at the counter now, and an overlay over it that takes every apply from here. */
  async function freshOverlay() {
    await listening;
    const mod = await import('../../server/dist/rdf/star/overlay.js').catch(() => null);
    assert.equal(typeof mod?.StarOverlay, 'function', 'rdf/star/overlay.js holds the write overlay (StarOverlay)');
    cache.drop(S);
    const base = await cache.load(S, { pageRows: 5_000 });
    fed = new mod.StarOverlay(base);
    return { base, overlay: fed };
  }
  const writesNow = async () => (await d.col(`${S}_rdf_state`).findOne({ _id: 'state' })).writes;
  /** The view of `overlay` at `writes`, which must be one (not a reason it has none). */
  const viewOf = (overlay, writes) => {
    const view = overlay.viewAt(writes);
    assert.equal(typeof view, 'object', `the overlay has a view at ${writes}: ${String(view)}`);
    return view;
  };

  /**
   * Every answer of the reads of `x` (a snapshot or a view) for both readers, each subject named by its term id (sids differ between a
   * view and a fresh load): subjects of every (p, o) and objects of every (s, p) of `universe`, value-column ranges `ranges` per predicate,
   * subjectsWith, pairs, single and the statement counts. An absent column answers as an empty one.
   */
  function answersOf(x, universe, ranges) {
    const out = {};
    const named = (bm) => [...bm].map(sid => x.termOf(sid)).sort((a, b) => a - b);
    const rangeAnswers = (column, list) => list.map(([lo, hi]) => [column ? named(column.between(lo, hi)) : [], column ? column.count(lo, hi) : 0]);
    for (const files of [false, true]) {
      const read = x.read(files);
      const a = { statements: x.statements(files), subjects: {}, objects: {}, views: {}, numeric: {}, temporal: {}, with: {}, pairs: {}, single: {} };
      for (const [p, o] of universe.po) a.subjects[`${p} ${o}`] = named(read.subjects(p, o));
      for (const [s, p] of universe.sp) {
        const sid = x.sidOf(s);
        a.objects[`${s} ${p}`] = sid < 0 ? [] : [...read.objects(sid, p)];
        a.views[`${s} ${p}`] = sid < 0 ? [] : [...read.objectsView(sid, p)];
      }
      for (const p of universe.p) {
        a.numeric[p] = rangeAnswers(read.numeric(p), ranges.numeric);
        const t = read.temporal(p);
        a.temporal[p] = [rangeAnswers(t?.zoned ?? null, ranges.temporal), rangeAnswers(t?.unzoned ?? null, ranges.temporal)];
        a.with[p] = named(read.subjectsWith(p));
        const { sids, objects } = read.pairs(p);
        a.pairs[p] = [...sids].map((sid, k) => `${x.termOf(sid)} ${objects[k]}`).sort();
        const single = read.single(p);
        a.single[p] = single === null ? null : [...single.keys()].filter(sid => single[sid] !== 0).map(sid => `${x.termOf(sid)} ${single[sid] - 1}`).sort();
      }
      out[files ? 'files' : 'knowledge'] = a;
    }
    return out;
  }

  /** The (p, o), (s, p) and predicates of the rows now and of `earlier` rows, so a statement gone is asked too. */
  async function universeOf(earlier) {
    const all = [...earlier, ...await d.col(`${S}_rdf_quads`).find({}).toArray()];
    const uniq = (pairs) => [...new Map(pairs.map(x => [x.join(' '), x])).values()];
    return { po: uniq(all.map(r => [r.p, r.o])), sp: uniq(all.map(r => [r.s, r.p])), p: [...new Set(all.map(r => r.p))] };
  }

  it('S13b1: after each of a seeded sequence of writes over subjects and terms it holds, the view answers every read as a fresh load at that counter', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const rand = seeded(13_961);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    const earlier = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const recordIds = (await d.col(`${S}_rdf_records`).find({}, { projection: { _id: 1 } }).toArray()).map(r => r._id);
    const split = (key) => { const at = key.indexOf(':'); return [key.slice(0, at), key.slice(at + 1)]; };
    // Before the load: a file record states three statements of entities' records too (in K), which the first write moves to F.
    const shared = [];
    for (const id of ['e1', 'e2', 'e4']) shared.push((await recordStatements(d, S, 'entity', id)).find(st => st[1].endsWith('weight')) ?? assert.fail(`${id} states a weight`));
    const fileId = split(recordIds.find(k => k.startsWith('file:')))[1];
    await applyRecords(d, S, [{ kind: 'file', id: fileId, statements: [...await recordStatements(d, S, 'file', fileId), ...shared] }]);
    const { base, overlay } = await freshOverlay();
    const rows = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const ranges = {
      numeric: Array.from({ length: 12 }, () => { const lo = -2 + rand() * 16; return [lo, lo + rand() * 8]; }),
      temporal: Array.from({ length: 12 }, () => { const lo = Date.parse('2026-01-30T00:00:00Z') + rand() * 30 * 86_400_000; return [lo, lo + rand() * 6 * 86_400_000]; }),
    };
    const steps = [async () => {
      for (const id of ['e1', 'e2', 'e4']) {
        const now = await recordStatements(d, S, 'entity', id);
        await applyRecords(d, S, [{ kind: 'entity', id, statements: now.filter(st => !st[1].endsWith('weight')) }]);
      }
      return 'three statements moved from K to F';
    }];
    for (let n = 0; n < 14; n++) {
      steps.push(async () => {
        const { keyOf } = await (await import('./_star-path.mjs')).termKeys(d, S);
        const [kind, id] = split(pick(recordIds));
        const now = await recordStatements(d, S, kind, id);
        const op = now.length === 0 ? 'copy' : pick(['drop', 'swap', 'copy']);
        let next = now;
        if (op === 'drop') next = now.filter((_, k) => k !== Math.floor(rand() * now.length));
        if (op === 'swap') {
          // An object of the same predicate another row holds: a number, a time or an address the dictionary has.
          const k = Math.floor(rand() * now.length);
          const p = now[k][1];
          const other = rows.filter(r => keyOf.get(r.p) === p);
          next = now.map((st, j) => (j === k ? [st[0], st[1], keyOf.get(pick(other).o)] : st));
        }
        if (op === 'copy') {
          // A statement of a subject the record states, with a predicate and object another row holds.
          const r = pick(rows);
          const s = now.length > 0 ? pick(now)[0] : keyOf.get(pick(rows).s);
          next = [...now, [s, keyOf.get(r.p), keyOf.get(r.o)]];
        }
        await applyRecords(d, S, [{ kind, id, statements: next }]);
        return `${op} on ${kind}:${id}`;
      });
    }
    let entries = 0;
    for (const step of steps) {
      const what = await step();
      const writes = await writesNow();
      const view = viewOf(overlay, writes);
      const fresh = await new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S, { pageRows: 5_000 });
      assert.equal(fresh.seq, writes, 'the fresh load is at the same counter');
      const universe = await universeOf(earlier);
      assert.deepEqual(answersOf(view, universe, ranges), answersOf(fresh, universe, ranges), `after ${what} (write ${writes}): the view answers as a fresh load`);
      entries++;
    }
    assert.equal(entries, steps.length);
    assert.ok(base.seq < await writesNow(), 'the base stayed at its own counter');
  });

  it('S13b1: a view taken at a counter answers the same after later writes land, and an evaluation that yields while one lands answers its own counter', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const { evaluated } = await import('./_star-evaluator.mjs');
    const { overlay } = await freshOverlay();
    // The weights the seed stated, from the rows read before any write (the seeded sequence above moved and dropped some since): weights[k]
    // is the literal of k * 1.5.
    const weightRows = rows.filter(r => keyOf(r.p).endsWith('weight'));
    const weightP = keyOf(weightRows[0].p);
    const byValue = new Map(weightRows.map(r => [Number(literalOf(keyOf(r.o)).value), keyOf(r.o)]));
    const weights = [...Array(9).keys()].map(k => byValue.get(k * 1.5) ?? assert.fail(`the seed states the weight ${k * 1.5}`));
    /** Entity `id` with the one weight `w` (its record's other statements as the index holds them). */
    const setWeight = async (id, w) => {
      const subject = keyOf(rows.find(r => keyOf(r.s).endsWith(`/${id}`)).s);
      const now = await recordStatements(d, S, 'entity', id);
      return applyRecords(d, S, [{ kind: 'entity', id, statements: [...now.filter(st => st[1] !== weightP), [subject, weightP, w]] }]);
    };
    const w0 = await setWeight('e10', weights[1]);
    const v0 = viewOf(overlay, w0);
    const universe = await universeOf([]);
    const ranges = { numeric: [[0, 3], [2, 9], [-1, 20]], temporal: [[0, Date.parse('2027-01-01T00:00:00Z')]] };
    const at0 = answersOf(v0, universe, ranges);
    for (const [id, w] of [['e11', weights[2]], ['e12', weights[3]], ['e10', weights[4]]]) await setWeight(id, w);
    assert.deepEqual(answersOf(v0, universe, ranges), at0, 'the view taken at the counter answers the same after three later writes');
    assert.deepEqual(answersOf(viewOf(overlay, w0), universe, ranges), at0, 'and the view at that counter taken again does');

    // An evaluation at counter W1 that yields (its constants are looked up only once the next write has landed) answers W1's state.
    const text = `SELECT ?s ?w WHERE { ?s <${weightP.slice(1)}> ?w . FILTER (?w < 4) }`;
    const w1 = await writesNow();
    const v1 = viewOf(overlay, w1);
    const want = await evaluated(v1, text);
    let landed;
    const gate = new Promise(resolve => { landed = resolve; });
    const dictionary = { idsOf: async (keys) => { await gate; return v1.dictionary.idsOf(keys); }, termsOf: (ids) => v1.dictionary.termsOf(ids) };
    const pending = evaluated(v1, text, { dictionary });
    // From 6 (weights[4], above the filter) to 0 (weights[0], below it).
    const w2 = await setWeight('e10', weights[0]);
    landed();
    const got = await pending;
    assert.ok(w2 > w1, 'the write landed while the evaluation waited');
    assert.deepEqual(got.rows.map(String).sort(), want.rows.map(String).sort(), 'the evaluation answers the state at its own counter');
    const after = await evaluated(viewOf(overlay, w2), text);
    assert.notDeepEqual(after.rows.map(String).sort(), want.rows.map(String).sort(), 'the write changed the answer at its own counter');
  });

  it('S13b1: an ordered slice after a write to its ORDER BY predicate walks no rank column and answers as a fresh load', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const { evaluated, sameAnswer, unsliced } = await import('./_star-evaluator.mjs');
    const { overlay } = await freshOverlay();
    const rankP = keyOf(rows.find(r => keyOf(r.p).endsWith('/rank') || keyOf(r.p).endsWith('#rank')).p).slice(1);
    const text = `SELECT ?s ?r WHERE { ?s <${rankP}> ?r } ORDER BY ?r LIMIT 4`;
    const before = await evaluated(viewOf(overlay, await writesNow()), text);
    assert.equal(before.stats.walked, true, 'before the write the rank column is walked');
    const e3 = await recordStatements(d, S, 'entity', 'e3');
    const lowest = (await recordStatements(d, S, 'entity', 'e0')).find(st => st[1] === `I${rankP}`)[2];
    const writes = await applyRecords(d, S, [{ kind: 'entity', id: 'e3', statements: e3.map(st => (st[1] === `I${rankP}` ? [st[0], st[1], lowest] : st)) }]);
    const ours = await evaluated(viewOf(overlay, writes), text);
    assert.equal(ours.stats.walked, false, 'after a write to the ORDER BY predicate no rank column is walked');
    const fresh = await new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S);
    sameAnswer(ours, await evaluated(fresh, text), 'rank after a write', { key: 1, offset: 0, limit: 4 }, await evaluated(fresh, unsliced(text)));
  });

  it('S13b1, narrowed by S13b2: a gap closes the overlay until the next load; a subject or a term the snapshot lacks keeps it open', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const e5 = await recordStatements(d, S, 'entity', 'e5');
    const same = () => applyRecords(d, S, [{ kind: 'entity', id: 'e5', statements: e5 }]);

    let { overlay, base } = await freshOverlay();
    const writes = await same();
    viewOf(overlay, writes);
    await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $inc: { writes: 1 } });
    assert.equal(overlay.viewAt(writes + 1), 'ahead', 'a counter no event named yet: the overlay is behind it');
    const gap = await same();
    assert.equal(overlay.viewAt(gap), 'closed', 'an event whose counter is not the next: the overlay closes');
    assert.equal(overlay.viewAt(writes), 'closed', 'and serves no counter after it');

    ({ overlay, base } = await freshOverlay());
    // A statement whose subject is a term the snapshot holds only as a predicate: a new subject, numbered past the base's.
    const p = e5[0][1];
    const { idOf } = await (await import('./_star-path.mjs')).termKeys(d, S);
    await applyRecords(d, S, [{ kind: 'entity', id: 'q961-s13b1-subject', statements: [[p, e5[0][1], e5[0][2]]] }]);
    const atSubject = overlay.viewAt(await writesNow());
    assert.equal(typeof atSubject, 'object', `a subject the snapshot lacks keeps the overlay open: ${String(atSubject)}`);
    assert.equal(atSubject.sidOf(idOf.get(p)), base.subjectCount, 'the new subject has the next number past the base\'s');
    assert.equal(atSubject.subjectCount, base.subjectCount + 1, 'the view counts it');
    assert.equal(typeof overlay.viewAt(await same()), 'object', 'and a later write over held terms is served');

    ({ overlay, base } = await freshOverlay());
    const fresh = `L${JSON.stringify(['q961 s13b1 new', '', ''])}`;
    await applyRecords(d, S, [{ kind: 'entity', id: 'q961-s13b1-term', statements: [[e5[0][0], e5[0][1], fresh]] }]);
    const atTerm = overlay.viewAt(await writesNow());
    assert.equal(typeof atTerm, 'object', `a term the snapshot lacks keeps the overlay open: ${String(atTerm)}`);
    const id = (await (await import('./_star-path.mjs')).termKeys(d, S)).idOf.get(fresh);
    assert.equal(base.dictionary.kindOf(id), 0, 'the base does not hold the new term');
    assert.deepEqual((await atTerm.dictionary.idsOf([fresh])).get(fresh), id, 'the view\'s dictionary holds the new term');
    assert.equal(typeof overlay.viewAt(await same()), 'object', 'and a later write over held terms is served');
    fed = null;
  });

  it('S13b2: after each of a seeded sequence of writes that add 1 to 50 records, the view answers every read as a fresh load at that counter', async () => {
    const { applyRecords, termKeys } = await import('./_star-path.mjs');
    const rand = seeded(13_962);
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    const earlier = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const { base, overlay } = await freshOverlay();
    const baseSubjects = new Set((await d.col(`${S}_rdf_quads`).find({}).toArray()).map(r => r.s));
    const { keyOf } = await termKeys(d, S);
    const baseRows = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const predicateOf = (suffix) => keyOf.get(baseRows.find(r => keyOf.get(r.p).endsWith(suffix)).p);
    const [weight, created, label, type] = [predicateOf('weight'), predicateOf('/created'), predicateOf('#label'), predicateOf('rdf-syntax-ns#type')];
    // A plain string the base holds (a label), whose xsd:string twin a write may add; a subject IRI the base holds, to address new ones by.
    const plainLabels = baseRows.filter(r => keyOf.get(r.p) === label).map(r => keyOf.get(r.o)).filter(k => JSON.parse(k.slice(1))[1] === '');
    const subjectBase = keyOf.get(baseRows.find(r => keyOf.get(r.s).endsWith('/e0')).s).replace(/\/e0$/, '');
    const XSD_DECIMAL = `${XSD}decimal`;
    const ranges = {
      numeric: Array.from({ length: 12 }, () => { const lo = -2 + rand() * 16; return [lo, lo + rand() * 8]; }),
      temporal: Array.from({ length: 12 }, () => { const lo = Date.parse('2026-01-30T00:00:00Z') + rand() * 30 * 86_400_000; return [lo, lo + rand() * 6 * 86_400_000]; }),
    };
    let made = 0;
    /** One new record: a new subject with a new class, a new number, a new time, a label in a new tag or the twin of a base label. */
    const newRecord = () => {
      const n = made++;
      const s = `I${subjectBase}/q961-s13b2-${n}`;
      const sts = [[s, type, `I${XSD}q961-s13b2-class-${n % 3}`]];
      sts.push([s, weight, `L${JSON.stringify([(rand() * 14).toFixed(4), XSD_DECIMAL, ''])}`]);
      if (rand() < 0.6) sts.push([s, created, `L${JSON.stringify([`2026-02-${String(1 + Math.floor(rand() * 27)).padStart(2, '0')}T${String(Math.floor(rand() * 24)).padStart(2, '0')}:07:00${rand() < 0.5 ? 'Z' : ''}`, `${XSD}dateTime`, ''])}`]);
      const twin = pick(plainLabels);
      if (rand() < 0.5) sts.push([s, label, `L${JSON.stringify([JSON.parse(twin.slice(1))[0], `${XSD}string`, ''])}`]);
      else sts.push([s, label, `L${JSON.stringify([`q961 s13b2 thing ${n}`, '', pick(['', 'it-ch', 'nl-be'])])}`]);
      // Now and then a statement whose object is another new subject, or a base one.
      if (n > 0 && rand() < 0.3) sts.push([s, `I${subjectBase}/q961-s13b2#next`, `I${subjectBase}/q961-s13b2-${Math.floor(rand() * n)}`]);
      return { kind: rand() < 0.2 ? 'file' : 'entity', id: `q961-s13b2-${n}`, statements: sts };
    };
    for (let step = 0; step < 8; step++) {
      const count = step === 0 ? 1 : step === 1 ? 50 : 1 + Math.floor(rand() * 50);
      const writes = await applyRecords(d, S, Array.from({ length: count }, newRecord));
      const view = viewOf(overlay, writes);
      const fresh = await new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S, { pageRows: 5_000 });
      assert.equal(fresh.seq, writes, 'the fresh load is at the same counter');
      const now = await d.col(`${S}_rdf_quads`).find({}).toArray();
      const added = new Set(now.map(r => r.s).filter(s => !baseSubjects.has(s)));
      assert.equal(view.subjectCount, base.subjectCount + added.size, `after write ${step} (${count} records): the view counts the base's subjects and the new ones`);
      const universe = await universeOf(earlier);
      assert.deepEqual(answersOf(view, universe, ranges), answersOf(fresh, universe, ranges), `after write ${step} (${count} records, counter ${writes}): the view answers as a fresh load`);
      for (const r of now.filter(q => !baseSubjects.has(q.s)).slice(0, 40)) {
        assert.equal(view.dictionary.keyOf(r.o), fresh.dictionary.keyOf(r.o), `term ${r.o}: the view's dictionary names it as a fresh load's`);
        assert.equal(view.dictionary.canonicalOf(r.o), fresh.dictionary.canonicalOf(r.o), `term ${r.o}: its canonical id`);
        assert.equal(view.dictionary.twinOf(r.o), fresh.dictionary.twinOf(r.o), `term ${r.o}: its twin`);
        assert.deepEqual(view.literalOf(r.o), fresh.literalOf(r.o), `term ${r.o}: its literal value`);
      }
    }
    assert.ok(made >= 60, `the writes added ${made} records`);
    fed = null;
  });

  it('S13b2: a star snapshot and a view print as a one-line summary', async () => {
    const { inspect } = await import('node:util');
    const { applyRecords } = await import('./_star-path.mjs');
    const { base, overlay } = await freshOverlay();
    const oneLine = (what, x) => {
      const text = inspect(x);
      assert.ok(text.length < 500 && !text.includes('\n'), `${what} prints as one line under 500 characters (${text.length})`);
    };
    oneLine('the snapshot', base);
    oneLine('its dictionary', base.dictionary);
    const e6 = (await d.col(`${S}_rdf_quads`).find({}).limit(1).toArray())[0];
    const { keyOf: k } = await (await import('./_star-path.mjs')).termKeys(d, S);
    const writes = await applyRecords(d, S, [{ kind: 'entity', id: 'q961-s13b2-inspect', statements: [[k.get(e6.s), k.get(e6.p), `L${JSON.stringify(['q961 s13b2 inspect', '', ''])}`]] }]);
    const view = viewOf(overlay, writes);
    oneLine('a view', view);
    oneLine('a view\'s dictionary', view.dictionary);
    oneLine('the overlay', overlay);
    fed = null;
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // S13c: a load that writes land under (design s13 §3c row c1, §3e case 9).

  /** A load of `S` in pages of {@link PAGE} rows that runs `steps[k]` (an apply each) after its page k + 1 and before the next. */
  let pagesSeen = 0;
  const loadUnder = (steps, pageRows = PAGE) => {
    pagesSeen = 0;
    cache.drop(S);
    return cache.load(S, { pageRows, betweenPages: async () => { const step = steps[pagesSeen++]; if (step) await step(); } });
  };

  it('S13c: a load that writes land between its pages is accepted, and its view at its own counter and later answers every read as a quiet load', async () => {
    const { applyRecords, recordStatements, termKeys } = await import('./_star-path.mjs');
    await listening;
    fed = null;
    const mod = await import('../../server/dist/rdf/star/overlay.js');
    const earlier = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const { keyOf: k } = await termKeys(d, S);
    const weightP = k.get(earlier.find(r => k.get(r.p).endsWith('weight')).p);
    const weightsHeld = [...new Set(earlier.filter(r => k.get(r.p) === weightP).map(r => k.get(r.o)))];
    const subjectOf = (id) => k.get(earlier.find(r => k.get(r.s).endsWith(`/${id}`)).s);
    const typeP = k.get(earlier.find(r => k.get(r.p).endsWith('rdf-syntax-ns#type')).p);
    const typeHeld = k.get(earlier.find(r => k.get(r.p) === typeP).o);
    /** Entity `id` with weight `w` in place of the ones it states. */
    const reweigh = async (id, w) => {
      const now = await recordStatements(d, S, 'entity', id);
      return applyRecords(d, S, [{ kind: 'entity', id, statements: [...now.filter(st => st[1] !== weightP), [subjectOf(id), weightP, w]] }]);
    };
    const NEW_TERM = `L${JSON.stringify(['q961 s13c a term the window brought', '', ''])}`;
    const newSubject = (n) => `${subjectOf('e0').replace(/\/e0$/, '')}/q961-s13c-${n}`;
    // One write after each of the first pages: new records, changed values (on subjects both early and late in `_id` order, so some
    // page reads each before its write and some after), a deleted record, a new term; then a value changed a second time.
    const steps = [
      () => applyRecords(d, S, [0, 1].map(n => ({ kind: 'entity', id: `q961-s13c-${n}`, statements: [[newSubject(n), typeP, typeHeld], [newSubject(n), weightP, weightsHeld[n]]] }))),
      () => reweigh('e7', weightsHeld[3]),
      () => reweigh('e55', weightsHeld[4]),
      () => applyRecords(d, S, [{ kind: 'entity', id: 'e40', statements: [] }]),
      async () => { const now = await recordStatements(d, S, 'entity', 'e15'); return applyRecords(d, S, [{ kind: 'entity', id: 'e15', statements: [...now, [subjectOf('e15'), now[0][1], NEW_TERM]] }]); },
      () => reweigh('e7', weightsHeld[5]),
    ];
    const s0 = await writesNow();
    const base = await loadUnder(steps);
    assert.ok(pagesSeen > steps.length, `the load called its betweenPages hook after each page (${pagesSeen} calls for ${steps.length} writes)`);
    const s1 = await writesNow();
    assert.equal(s1, s0 + steps.length, 'every write landed while the load ran');
    assert.equal(base.seq, s1, 'the load stands at the counter it read after its last page');
    const overlay = new mod.StarOverlay(base);
    fed = overlay;
    assert.equal(overlay.viewAt(s1 - 1), 'older', 'below that counter the loaded rows mix states: no view');
    const quiet = async () => new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S, { pageRows: 5_000 });
    const ranges = { numeric: [[0, 3], [2, 9], [-1, 20], [4.5, 4.5]], temporal: [[0, Date.parse('2027-01-01T00:00:00Z')]] };
    const fresh = await quiet();
    assert.equal(fresh.seq, s1, 'the quiet load is at the same counter');
    const universe = await universeOf(earlier);
    assert.deepEqual(answersOf(viewOf(overlay, s1), universe, ranges), answersOf(fresh, universe, ranges), `at the load's counter ${s1}: the view answers as a quiet load`);
    assert.equal(viewOf(overlay, s1).dictionary.keyOf(fresh.dictionary.idOf(NEW_TERM)), NEW_TERM, 'the term the window brought is named');

    const later = await reweigh('e55', weightsHeld[1]);
    const fresh2 = await quiet();
    assert.equal(fresh2.seq, later);
    assert.deepEqual(answersOf(viewOf(overlay, later), await universeOf(earlier), ranges), answersOf(fresh2, await universeOf(earlier), ranges), `at a later counter ${later}: the view answers as a quiet load`);
    fed = null;
  });

  it('S13c: a load whose window holds a counter no apply named, or that a rebuild swapped under, or whose state had no counter, is refused', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const e5 = await recordStatements(d, S, 'entity', 'e5');
    const same = () => applyRecords(d, S, [{ kind: 'entity', id: 'e5', statements: e5 }]);
    // A counter raised with no event (as another process would), then an apply announced: the window has a gap.
    await assert.rejects(loadUnder([same, async () => { await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $inc: { writes: 1 } }); await same(); }]),
      { name: 'SnapshotMoved' }, 'a window with a gap is refused');
    const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await rebuildModule();
    await assert.rejects(loadUnder([same, async () => {
      const build = await beginTripleIndexBuild(S);
      assert.ok(build, 'the build row was free');
      await fillTripleIndexBuild(build);
      await swapTripleIndexBuild(build);
    }]), { name: 'SnapshotMoved' }, 'a load a rebuild swapped under is refused');
    await followUntilReady(d, S);
    const state = await d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $unset: { writes: '' } });
    try {
      await assert.rejects(loadUnder([same]), { name: 'SnapshotMoved' }, 'a load from a state with no counter that moved is refused');
    } finally {
      // Past every value the counter held, so no later apply repeats one.
      await d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { writes: state.writes + 100 } });
    }
    const quiet = await loadUnder([]);
    assert.equal(quiet.seq, await writesNow(), 'a load with no write under it is accepted at the counter');
  });

  it('S13c: a load over a large predicate never holds the event loop for more than a slice while it builds its lists', async (t) => {
    const { applyRecords, loopHeldByEngine } = await import('./_star-path.mjs');
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: BIG }]);
    await landAll(d, BIG, [['entities', entityDoc(BIG, 'big-0', 'Big 0', 'thing')]]);
    await followUntilReady(d, BIG);
    // BIG_RECORDS subjects, each stating one predicate with BIG_PER_RECORD distinct objects of BIG_OBJECTS: one large predicate.
    const rel = 'Ihttp://example.org/q961-s13c#rel';
    const object = (j) => `Ihttp://example.org/q961-s13c/o${j}`;
    for (let from = 0; from < BIG_RECORDS; from += BIG_BATCH) {
      await applyRecords(d, BIG, Array.from({ length: BIG_BATCH }, (_, x) => {
        const i = from + x;
        const s = `Ihttp://example.org/q961-s13c/s${i}`;
        return { kind: 'entity', id: `big-s${i}`, statements: Array.from({ length: BIG_PER_RECORD }, (_, j) => [s, rel, object((i * 7 + j * 13) % BIG_OBJECTS)]) };
      }));
    }
    assert.ok(await d.col(`${BIG}_rdf_quads`).estimatedDocumentCount() >= BIG_RECORDS * BIG_PER_RECORD, 'the large predicate is stored');
    // Small pages, so the largest delay is the list building's and not one page's decoding; the collector's pauses apart (S13d3).
    const { result: big, engineMs, collectorMs, notRunningMs, rawMs } = await loopHeldByEngine(() => cache.load(BIG, { pageRows: 2_000 }));
    assert.ok(big.statements(false) >= BIG_RECORDS * BIG_PER_RECORD, 'the load holds the large predicate');
    const figures = `largest engine delay ${engineMs.toFixed(1)} ms, largest collector pause ${collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${notRunningMs.toFixed(1)} ms`;
    t.diagnostic(`during the load: ${figures}, largest delay with the collector in ${rawMs.toFixed(1)} ms (load ${big.loadMs} ms)`);
    assert.ok(engineMs <= LOOP_DELAY_BOUND_MS, `the engine held the event loop at most ${LOOP_DELAY_BOUND_MS} ms at a time during the load (${figures})`);
    cache.drop(BIG);
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // S13d: the in-memory fold of a snapshot and its overlay into a new snapshot (design s13 §3c row c2, §3e cases 6 and 10).

  /**
   * A fresh load held by a cache of its own under `limits` (read live; each read is logged in `asked` as `limits`), with an overlay held
   * beside it that takes every apply from here: after a fold's swap, the overlay the cache holds over the folded snapshot.
   */
  async function heldOverlay(limits = { spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }) {
    await listening;
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    const { StarOverlay } = await import('../../server/dist/rdf/star/overlay.js');
    const asked = [];
    const own = new SnapshotCache(() => { asked.push('limits'); return limits; });
    const base = await own.load(S, { pageRows: 5_000 });
    const overlay = new StarOverlay(base);
    assert.equal(typeof own.holdOverlay, 'function', 'the cache holds a snapshot\'s overlay beside it (holdOverlay)');
    own.holdOverlay(S, overlay);
    fed = { ingest: (event) => own.overlayOf(S)?.ingest(event) };
    asked.length = 0;
    return { own, base, overlay, limits, asked };
  }

  /** The fold module (`fold.ts`), which must exist. */
  async function foldModule() {
    const mod = await import('../../server/dist/rdf/star/fold.js').catch(() => null);
    assert.equal(typeof mod?.foldDue, 'function', 'rdf/star/fold.js says when an overlay is folded (foldDue)');
    return mod;
  }

  /**
   * `count` new records over `S` named `<prefix>-<n>`, from `rand`: a new subject each, with a class, a new number, now and then a time, a
   * label in a new tag or the xsd:string twin of a base label, and now and then a link to an earlier one; a fifth are file records.
   */
  async function newRecords(prefix, count, rand) {
    const { termKeys } = await import('./_star-path.mjs');
    const { keyOf: k } = await termKeys(d, S);
    const predicateOf = (suffix) => k.get(rows.find(r => k.get(r.p).endsWith(suffix)).p);
    const [weight, created, label, type] = [predicateOf('weight'), predicateOf('/created'), predicateOf('#label'), predicateOf('rdf-syntax-ns#type')];
    const plainLabels = rows.filter(r => k.get(r.p) === label).map(r => k.get(r.o)).filter(key => JSON.parse(key.slice(1))[1] === '');
    const subjectBase = k.get(rows.find(r => k.get(r.s).endsWith('/e0')).s).replace(/\/e0$/, '');
    const pick = (xs) => xs[Math.floor(rand() * xs.length)];
    return Array.from({ length: count }, (_, n) => {
      const s = `I${subjectBase}/${prefix}-${n}`;
      const sts = [[s, type, `I${XSD}${prefix}-class-${n % 4}`], [s, weight, `L${JSON.stringify([(rand() * 14).toFixed(4), `${XSD}decimal`, ''])}`]];
      if (rand() < 0.6) sts.push([s, created, `L${JSON.stringify([`2026-02-${String(1 + Math.floor(rand() * 27)).padStart(2, '0')}T${String(Math.floor(rand() * 24)).padStart(2, '0')}:09:00${rand() < 0.5 ? 'Z' : ''}`, `${XSD}dateTime`, ''])}`]);
      if (rand() < 0.5) sts.push([s, label, `L${JSON.stringify([JSON.parse(pick(plainLabels).slice(1))[0], `${XSD}string`, ''])}`]);
      else sts.push([s, label, `L${JSON.stringify([`${prefix} thing ${n}`, '', pick(['', 'it-ch', 'nl-be'])])}`]);
      if (n > 0 && rand() < 0.3) sts.push([s, `I${subjectBase}/${prefix}#next`, `I${subjectBase}/${prefix}-${Math.floor(rand() * n)}`]);
      return { kind: rand() < 0.2 ? 'file' : 'entity', id: `${prefix}-${n}`, statements: sts };
    });
  }

  /** The predicates of each layer (`k p`, `f p`) whose statements differ between the rows `a` and `b` of `rdf_quads`. */
  function touchedBetween(a, b) {
    const layer = (r) => (r.nK > 0 ? 'k' : r.nF > 0 ? 'f' : '');
    const of = (xs) => new Map(xs.map(r => [`${r.s} ${r.p} ${r.o}`, layer(r)]));
    const [x, y] = [of(a), of(b)];
    const out = new Set();
    for (const r of [...a, ...b]) {
      const [was, now] = [x.get(`${r.s} ${r.p} ${r.o}`) ?? '', y.get(`${r.s} ${r.p} ${r.o}`) ?? ''];
      if (was === now) continue;
      for (const l of [was, now]) if (l !== '') out.add(`${l} ${r.p}`);
    }
    return out;
  }

  const quietLoad = async () => new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S, { pageRows: 5_000 });

  it('S13d: past 8 192 changed statements a fold is due; the folded snapshot answers every read as a fresh load at its counter, keeps the numbers new subjects had, shares the lists of untouched predicates, and reads and writes during a fold go to the old snapshot and its overlay', async () => {
    const { applyRecords, recordStatements, termKeys } = await import('./_star-path.mjs');
    const { foldDue } = await foldModule();
    const rand = seeded(13_963);
    const earlier = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const { own, base, overlay, asked } = await heldOverlay();
    assert.equal(foldDue(overlay), false, 'an overlay with no change is not folded');
    const records = await newRecords('q961-s13d', 2_400, rand);
    await applyRecords(d, S, records.slice(0, 40));
    assert.equal(foldDue(overlay), false, `a small overlay is not folded (${overlay.statements} statements)`);
    for (let from = 40; from < records.length; from += 240) await applyRecords(d, S, records.slice(from, Math.min(records.length, from + 240)));
    // Changes to records the base holds: values changed, a record deleted.
    const { keyOf: k } = await termKeys(d, S);
    const weightP = k.get(earlier.find(r => k.get(r.p).endsWith('weight')).p);
    for (const [id, to] of [['e20', 'e30'], ['e21', 'e31'], ['e22', 'e32']]) {
      const w = (await recordStatements(d, S, 'entity', to)).find(st => st[1] === weightP);
      const now = await recordStatements(d, S, 'entity', id);
      if (w) await applyRecords(d, S, [{ kind: 'entity', id, statements: [...now.filter(st => st[1] !== weightP), [now[0][0], weightP, w[2]]] }]);
    }
    const h = await applyRecords(d, S, [{ kind: 'entity', id: 'e44', statements: [] }]);
    assert.ok(overlay.statements > FOLD_PAST, `the overlay holds more than ${FOLD_PAST} changed statements (${overlay.statements})`);
    assert.equal(foldDue(overlay), true, 'past it, a fold is due');
    const pinned = viewOf(overlay, h);
    const rowsAtH = await d.col(`${S}_rdf_quads`).find({}).toArray();
    const universe = await universeOf(earlier);
    const ranges = { numeric: [[0, 3], [2, 9], [-1, 20], [4.5, 4.5]], temporal: [[0, Date.parse('2027-01-01T00:00:00Z')], [Date.parse('2026-02-03T00:00:00Z'), Date.parse('2026-02-11T00:00:00Z')]] };
    const atH = answersOf(pinned, universe, ranges);

    const steps = [];
    const folded = await own.fold(S, { betweenSteps: async (step) => { steps.push(step); asked.push(step); } });
    assert.ok(steps.length >= 2, `the fold builds in steps (${steps.join(', ')})`);
    assert.equal(asked[0], 'limits', `the fold asked its admission before its first step (${asked.slice(0, 4).join(', ')})`);
    assert.equal(folded.seq, h, 'the folded snapshot stands at the overlay\'s head');
    assert.equal(folded.foldedFrom, base.seq, 'it names the counter of the snapshot it folded');
    assert.equal(folded.buildId, base.buildId);
    assert.equal(own.get(S), folded, 'the fold swapped the folded snapshot in');
    assert.equal(own.overlayOf(S).base, folded, 'beside an overlay of its own');
    const fresh = await quietLoad();
    assert.equal(fresh.seq, h, 'the fresh load is at the same counter');
    assert.deepEqual(answersOf(folded, universe, ranges), answersOf(fresh, universe, ranges), `at ${h}: the folded snapshot answers as a fresh load`);
    assert.deepEqual(answersOf(pinned, universe, ranges), atH, 'a view taken before the swap answers the same after it');
    const baseSubjects = new Set(earlier.map(r => r.s));
    const added = [...new Set(rowsAtH.map(r => r.s).filter(s => !baseSubjects.has(s)))];
    assert.ok(added.length >= 1_000, `the writes brought new subjects (${added.length})`);
    for (const s of added) assert.equal(folded.sidOf(s), pinned.sidOf(s), `new subject ${s} keeps the number the overlay gave it`);
    assert.equal(folded.subjectCount, pinned.subjectCount, 'the folded snapshot numbers the subjects the view did');
    for (const r of rowsAtH.filter(q => !baseSubjects.has(q.s)).slice(0, 60)) {
      assert.equal(folded.dictionary.keyOf(r.o), fresh.dictionary.keyOf(r.o), `term ${r.o}: named as a fresh load names it`);
      assert.equal(folded.dictionary.twinOf(r.o), fresh.dictionary.twinOf(r.o), `term ${r.o}: its twin`);
      assert.equal(folded.dictionary.canonicalOf(r.o), fresh.dictionary.canonicalOf(r.o), `term ${r.o}: its canonical id`);
      assert.deepEqual(folded.literalOf(r.o), fresh.literalOf(r.o), `term ${r.o}: its literal value`);
    }
    // Only touched predicates are rebuilt: an untouched predicate's lists are the base's own objects.
    const touched = touchedBetween(earlier, rowsAtH);
    let shared = 0;
    for (const layer of ['k', 'f']) {
      for (const p of new Set(earlier.map(r => r.p))) {
        const was = base.listsAt(layer, p);
        if (was === undefined) continue;
        if (touched.has(`${layer} ${p}`)) assert.notEqual(folded.listsAt(layer, p), was, `touched predicate ${p} (${layer}) was rebuilt`);
        else { assert.equal(folded.listsAt(layer, p), was, `untouched predicate ${p} (${layer}) is shared by reference`); shared++; }
      }
    }
    assert.ok(shared >= 1 && touched.size >= 3, `untouched predicates shared (${shared}), touched rebuilt (${touched.size})`);

    // A second fold: reads during it are answered by the old snapshot and its overlay; a write during it reaches the new overlay.
    const more = await newRecords('q961-s13d-more', 120, rand);
    const h2 = await applyRecords(d, S, more);
    const before = answersOf(viewOf(own.overlayOf(S), h2), universe, ranges);
    let during = null;
    const folded2 = await own.fold(S, { betweenSteps: async () => {
      if (during !== null) return;
      assert.equal(own.get(S), folded, 'during the fold the old snapshot is held');
      assert.deepEqual(answersOf(viewOf(own.overlayOf(S), h2), universe, ranges), before, 'a read during the fold answers from the old snapshot and its overlay');
      const e9 = await recordStatements(d, S, 'entity', 'e9');
      during = await applyRecords(d, S, [{ kind: 'entity', id: 'e9', statements: e9.filter(st => st[1] !== weightP) }]);
    } });
    assert.equal(during, h2 + 1, 'a write landed during the fold');
    assert.equal(folded2.seq, h2, 'the second fold stands at the head it started from');
    assert.equal(own.get(S), folded2);
    assert.equal(own.overlayOf(S).viewAt(h2 - 1), 'older', 'a counter below the folded snapshot\'s has no view: the read falls back');
    const fresh3 = await quietLoad();
    assert.equal(fresh3.seq, during);
    const universe3 = await universeOf(earlier);
    assert.deepEqual(answersOf(viewOf(own.overlayOf(S), during), universe3, ranges), answersOf(fresh3, universe3, ranges), `at ${during}: the write during the fold is in the new overlay`);
    fed = null;
  });

  it('S13d: a fold is admitted against the memory limits before it builds anything; one over a limit is refused while the snapshot and its overlay keep serving, and the overlay\'s bytes count in what the cache holds', async () => {
    const { applyRecords } = await import('./_star-path.mjs');
    await foldModule();
    const { own, base, overlay, limits, asked } = await heldOverlay();
    assert.equal(own.residentBytes(), base.bytes + overlay.bytes, 'the cache counts the snapshot and its overlay');
    const w = await applyRecords(d, S, await newRecords('q961-s13d-admit', 300, seeded(13_964)));
    assert.ok(overlay.bytes > 0, `the overlay holds bytes once it holds changes (${overlay.bytes})`);
    assert.equal(own.residentBytes(), base.bytes + overlay.bytes, 'the overlay\'s bytes count in what the cache holds');
    for (const [over, reason] of [['spaceBytes', 'space-limit'], ['totalBytes', 'total-limit']]) {
      const was = limits[over];
      // The snapshot fits; the snapshot and its overlay folded together do not.
      limits[over] = base.bytes + Math.floor(overlay.bytes / 2);
      asked.length = 0;
      try {
        await assert.rejects(own.fold(S, { betweenSteps: async (step) => { asked.push(step); } }), (e) => e.name === 'SnapshotRefused' && e.reason === reason,
          `a fold over the ${over} limit is refused (${reason})`);
      } finally { limits[over] = was; }
      assert.deepEqual(asked.filter(x => x !== 'limits'), [], `refused before any step was built (${asked.join(', ')})`);
      assert.equal(own.get(S), base, 'the snapshot stays held');
      assert.equal(own.overlayOf(S), overlay, 'beside its overlay');
      assert.equal(typeof overlay.viewAt(w), 'object', 'which keeps serving');
    }
    const w2 = await applyRecords(d, S, await newRecords('q961-s13d-admit-more', 20, seeded(13_965)));
    const fresh = await quietLoad();
    const universe = await universeOf([]);
    assert.deepEqual(answersOf(viewOf(overlay, w2), universe, { numeric: [[0, 20]], temporal: [] }), answersOf(fresh, universe, { numeric: [[0, 20]], temporal: [] }),
      'after a refused fold the overlay takes later writes and answers as a fresh load');
    fed = null;
  });

  it('S13d: after a fold of a write to the ORDER BY predicate, the rank column is walked again and the slice answers as a fresh load', async () => {
    const { applyRecords, recordStatements } = await import('./_star-path.mjs');
    const { evaluated, sameAnswer, unsliced } = await import('./_star-evaluator.mjs');
    await foldModule();
    const { own, overlay } = await heldOverlay();
    const rankP = keyOf(rows.find(r => keyOf(r.p).endsWith('/rank') || keyOf(r.p).endsWith('#rank')).p).slice(1);
    const text = `SELECT ?s ?r WHERE { ?s <${rankP}> ?r } ORDER BY ?r LIMIT 4`;
    const e3 = await recordStatements(d, S, 'entity', 'e3');
    const lowest = (await recordStatements(d, S, 'entity', 'e0')).find(st => st[1] === `I${rankP}`)[2];
    const writes = await applyRecords(d, S, [{ kind: 'entity', id: 'e3', statements: e3.map(st => (st[1] === `I${rankP}` ? [st[0], st[1], lowest] : st)) }]);
    assert.equal((await evaluated(viewOf(overlay, writes), text)).stats.walked, false, 'before the fold no rank column is walked');
    const folded = await own.fold(S);
    const ours = await evaluated(folded, text);
    assert.equal(ours.stats.walked, true, 'after the fold the rank column is walked again');
    const fresh = await quietLoad();
    sameAnswer(ours, await evaluated(fresh, text), 'rank after a fold', { key: 1, offset: 0, limit: 4 }, await evaluated(fresh, unsliced(text)));
    fed = null;
  });

  it('S13d3: the load measurement still sees a load step that holds the event loop for 60 ms, the collector left out', async (t) => {
    const { loopHeldByEngine, holdLoop } = await import('./_star-path.mjs');
    assert.equal(typeof loopHeldByEngine, 'function', 'the star helpers measure how long the engine held the event loop (loopHeldByEngine)');
    await listening;
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    const own = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
    let held = 0;
    // One step of the load, between its first and second page, holds the event loop BLOCKED_STEP_MS: an engine step that blocks too long.
    const hold = await loopHeldByEngine(() => own.load(S, { pageRows: PAGE, betweenPages: async (pages) => { if (pages === 1) held = holdLoop(BLOCKED_STEP_MS); } }));
    assert.equal(typeof hold.notRunningMs, 'number', 'the measurement reports the largest stall it left out as not running (notRunningMs)');
    assert.ok(held >= BLOCKED_STEP_MS, `the load's step spent ${held.toFixed(1)} ms of the main thread's CPU holding the event loop`);
    t.diagnostic(`a step blocked ${held.toFixed(1)} ms: largest engine delay ${hold.engineMs.toFixed(1)} ms, largest collector pause ${hold.collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${hold.notRunningMs.toFixed(1)} ms`);
    assert.ok(hold.engineMs > LOOP_DELAY_BOUND_MS, `a load step that blocks ${BLOCKED_STEP_MS} ms is measured as an engine delay over ${LOOP_DELAY_BOUND_MS} ms `
      + `(largest engine delay ${hold.engineMs.toFixed(1)} ms, largest collector pause ${hold.collectorMs.toFixed(1)} ms)`);
  });

  it('S13d4: the load measurement leaves out a 60 ms stall the process does not run through', async (t) => {
    const { loopHeldByEngine } = await import('./_star-path.mjs');
    await listening;
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    const own = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
    // One step of the load sleeps BLOCKED_STEP_MS on Atomics.wait: the loop is held, but the main thread spends no CPU, as when the
    // container waits for a CPU on a full host or is throttled. Such a stall is not the engine holding the loop.
    const slept = new Int32Array(new SharedArrayBuffer(4));
    const stall = await loopHeldByEngine(() => own.load(S, { pageRows: PAGE, betweenPages: async (pages) => { if (pages === 1) Atomics.wait(slept, 0, 0, BLOCKED_STEP_MS); } }));
    const figures = `largest engine delay ${stall.engineMs.toFixed(1)} ms, largest collector pause ${stall.collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${stall.notRunningMs?.toFixed(1)} ms, largest delay ${stall.rawMs.toFixed(1)} ms`;
    t.diagnostic(`a step slept ${BLOCKED_STEP_MS} ms: ${figures}`);
    assert.ok(stall.rawMs >= BLOCKED_STEP_MS - 5, `the measurement saw the loop held for the ${BLOCKED_STEP_MS} ms stall (${figures})`);
    assert.ok(stall.engineMs <= LOOP_DELAY_BOUND_MS, `a ${BLOCKED_STEP_MS} ms stall that spends no CPU is not counted as engine delay (${figures})`);
  });

  it('S13d7: the load measurement leaves out the collector\'s own CPU and a stall that come in one delay', async (t) => {
    const { loopHeldByEngine, mainThreadCpuMs } = await import('./_star-path.mjs');
    const v8 = await import('node:v8');
    const vm = await import('node:vm');
    await listening;
    const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
    const own = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc');
    // A heap large enough that a full collection spends more of the main thread's CPU than the bound, grown until it does.
    const retained = [];
    const collectionCpuMs = () => { const from = mainThreadCpuMs(); gc(); return mainThreadCpuMs() - from; };
    let alone = 0;
    while (alone <= 2 * LOOP_DELAY_BOUND_MS && retained.length < 16) {
      retained.push(Array.from({ length: 1_000_000 }, (_, i) => ({ i, at: [i] })));
      alone = collectionCpuMs();
    }
    assert.ok(alone > 2 * LOOP_DELAY_BOUND_MS, `a full collection of the grown heap spends ${alone.toFixed(1)} ms of the main thread's CPU, over twice the bound`);
    // One step of the load runs that collection and then sleeps BLOCKED_STEP_MS on Atomics.wait, in one delay: the collector's CPU and a
    // stall the process does not run through, neither of them the engine's (Full run 48998900651, S13d6: 56.4 ms counted so).
    const slept = new Int32Array(new SharedArrayBuffer(4));
    let collected = 0;
    const both = await loopHeldByEngine(() => own.load(S, { pageRows: PAGE, betweenPages: async (pages) => {
      if (pages === 1) { collected = collectionCpuMs(); Atomics.wait(slept, 0, 0, BLOCKED_STEP_MS); }
    } }));
    const millions = retained.length;
    retained.length = 0;
    const figures = `largest engine delay ${both.engineMs.toFixed(1)} ms, largest collector pause ${both.collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${both.notRunningMs.toFixed(1)} ms, largest delay ${both.rawMs.toFixed(1)} ms, the step's collection ${collected.toFixed(1)} ms of CPU`;
    t.diagnostic(`a step collected a heap of ${millions} million objects and slept ${BLOCKED_STEP_MS} ms: ${figures}`);
    assert.ok(collected > LOOP_DELAY_BOUND_MS, `the step's collection spent over ${LOOP_DELAY_BOUND_MS} ms of the main thread's CPU (${figures})`);
    assert.ok(both.rawMs >= BLOCKED_STEP_MS + LOOP_DELAY_BOUND_MS, `the measurement saw the loop held for the collection and the stall (${figures})`);
    assert.ok(both.engineMs <= LOOP_DELAY_BOUND_MS, `a collection and a stall in one delay are not counted as engine delay (${figures})`);
  });

  it('S13d: a load of a space of 1.3 M statements never holds the event loop for more than 50 ms at a time', async (t) => {
    const { loopHeldByEngine } = await import('./_star-path.mjs');
    const { Binary } = await import('mongodb');
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: HUGE }]);
    await landAll(d, HUGE, [['entities', entityDoc(HUGE, 'huge-0', 'Huge 0', 'thing')]]);
    await followUntilReady(d, HUGE);
    // LUBM 10's shape and size, written straight into the index: HUGE_SUBJECTS subjects of six classes, each with a name, a department
    // (of 1 000), a course (of 20 000), an advisor (of 10 000 of the subjects) and, for every other one, an e-mail address.
    const terms = d.col(`${HUGE}_rdf_terms`);
    let next = ((await terms.find({}).sort({ _id: -1 }).limit(1).toArray())[0]?._id ?? 0) + 1;
    // The terms the seed entity wrote are held already: their ids are the stored ones.
    const ids = new Map((await terms.find({ _id: { $gte: 0 } }).toArray()).map(t => [t.v ?? t.k, t._id]));
    const pendingTerms = [];
    const idOf = (key) => { let id = ids.get(key); if (id === undefined) { id = next++; ids.set(key, id); pendingTerms.push({ _id: id, k: key }); } return id; };
    const U = 'http://example.org/q961-s13d/univ#';
    const [type, name, member, course, advisor, email] = ['http://www.w3.org/1999/02/22-rdf-syntax-ns#type', `${U}name`, `${U}memberOf`, `${U}takesCourse`, `${U}advisor`, `${U}email`].map(x => idOf(`I${x}`));
    const subject = (i) => idOf(`I${U}person${i}`);
    for (let i = 0; i < HUGE_SUBJECTS; i++) subject(i);
    const quads = [];
    const flush = async (all) => {
      if (pendingTerms.length >= HUGE_INSERT_ROWS || (all && pendingTerms.length > 0)) await terms.insertMany(pendingTerms.splice(0), { ordered: false });
      if (quads.length >= HUGE_INSERT_ROWS || (all && quads.length > 0)) await d.col(`${HUGE}_rdf_quads`).insertMany(quads.splice(0), { ordered: false });
    };
    const quad = (s, p, o) => {
      const buf = Buffer.alloc(12);
      buf.writeUInt32BE(s, 0); buf.writeUInt32BE(p, 4); buf.writeUInt32BE(o, 8);
      quads.push({ _id: new Binary(buf), s, p, o, nK: 1, nF: 0 });
    };
    for (let i = 0; i < HUGE_SUBJECTS; i++) {
      const s = subject(i);
      quad(s, type, idOf(`I${U}Class${i % 6}`));
      quad(s, name, idOf(`L${JSON.stringify([`Person ${i}`, '', ''])}`));
      quad(s, member, idOf(`I${U}dept${i % 1_000}`));
      quad(s, course, idOf(`I${U}course${(i * 7) % 20_000}`));
      if (i % 2 === 0) quad(s, email, idOf(`L${JSON.stringify([`person${i}@example.org`, '', ''])}`));
      else quad(s, advisor, subject((i * 13) % 10_000));
      await flush(false);
    }
    await flush(true);
    // The writer's own term map goes before the load, so the delay measured is the load's and not a collection of the spec's heap.
    ids.clear();
    const stored = await d.col(`${HUGE}_rdf_quads`).estimatedDocumentCount();
    assert.ok(stored >= HUGE_SUBJECTS * HUGE_PER_SUBJECT, `the space holds ${stored} statements`);
    // The engine's own delays: the collector's pauses, which no slicing of a load step removes, are measured apart (S13d3).
    const { result: huge, engineMs, collectorMs, notRunningMs, rawMs } = await loopHeldByEngine(() => cache.load(HUGE));
    assert.ok(huge.statements(false) >= HUGE_SUBJECTS * HUGE_PER_SUBJECT, 'the load holds every statement');
    const figures = `largest engine delay ${engineMs.toFixed(1)} ms, largest collector pause ${collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${notRunningMs.toFixed(1)} ms`;
    t.diagnostic(`during the load of ${stored} statements: ${figures}, largest delay with the collector in ${rawMs.toFixed(1)} ms (load ${huge.loadMs} ms)`);
    assert.ok(engineMs <= LOOP_DELAY_BOUND_MS, `the engine held the event loop at most ${LOOP_DELAY_BOUND_MS} ms at a time during the load (${figures})`);
    cache.drop(HUGE);
  });

  it('S13d6: reading the stored quads of 1.3 M statements page by page takes a bounded share of the main thread per reply', async (t) => {
    const { loopHeldByEngine, mainThreadCpuMs } = await import('./_star-path.mjs');
    const { eachPageByRawId } = await import('../../server/dist/rdf/star/snapshot.js');
    const client = (await import('../../server/dist/db/mongo.js')).getMongo();
    // The space the case above wrote: this case reads its rows again, through the reader alone.
    const collection = `${HUGE}_rdf_quads`;
    const stored = await d.col(collection).estimatedDocumentCount();
    assert.ok(stored >= HUGE_SUBJECTS * HUGE_PER_SUBJECT, `the space holds ${stored} statements`);
    // Each reply's cost is the main thread's CPU from the command that asked for it to the next one: the decode for the monitoring
    // event, the cursor's decode of its rows and, at a page's end, the page's own step.
    // A collector pause inside a reply's span is left out of its cost, as loopHeldByEngine leaves it out: no reply size removes it.
    const asked = new Map();
    const spans = [];
    let open = null;
    const pauses = [];
    const observer = new PerformanceObserver((list) => { pauses.push(...list.getEntries()); });
    observer.observe({ entryTypes: ['gc'] });
    const ofQuads = (ev) => ev.command?.find === collection || ev.command?.collection === collection;
    const started = (ev) => {
      if (!ofQuads(ev)) return;
      const at = { cpu: mainThreadCpuMs(), wall: performance.now() };
      if (open !== null) spans.push({ rows: open.rows, from: open.at, to: at });
      open = null;
      asked.set(ev.requestId, at);
    };
    const succeeded = (ev) => {
      const at = asked.get(ev.requestId);
      if (at === undefined) return;
      asked.delete(ev.requestId);
      const batch = ev.reply?.cursor?.firstBatch ?? ev.reply?.cursor?.nextBatch ?? [];
      open = { rows: batch.length, at };
    };
    client.on('commandStarted', started);
    client.on('commandSucceeded', succeeded);
    let read = 0;
    let measured;
    try {
      measured = await loopHeldByEngine(() => eachPageByRawId(collection, {}, { _id: 1, s: 1, p: 1, o: 1, nK: 1, nF: 1 }, 10_000, (page) => { read += page.length; }));
    } finally {
      client.off('commandStarted', started);
      client.off('commandSucceeded', succeeded);
      await new Promise(resolve => setImmediate(resolve));
      pauses.push(...observer.takeRecords());
      observer.disconnect();
    }
    const replies = spans.map(({ rows, from, to }) => {
      let covered = 0;
      for (const p of pauses) covered += Math.max(0, Math.min(to.wall, p.startTime + p.duration) - Math.max(from.wall, p.startTime));
      return { rows, cpuMs: Math.max(0, to.cpu - from.cpu - covered) };
    });
    assert.equal(read, stored, 'the reader read every stored statement');
    assert.ok(replies.length > 0, 'command monitoring saw the replies of the read');
    const largest = replies.reduce((a, r) => (r.cpuMs > a.cpuMs ? r : a));
    const sorted = replies.map(r => r.cpuMs).sort((a, b) => a - b);
    // The 99th-percentile reply holds the bound: the regression this case was written for (a median of 13.6 ms a reply before S13d6)
    // moves every reply, while one reply the host's load stretched (12.9 ms once, against 8.0 ms on a quieter host) is one outlier.
    const p99 = sorted[Math.max(0, Math.ceil(sorted.length * REPLY_PERCENTILE) - 1)];
    const { engineMs, collectorMs, notRunningMs, worst } = measured;
    const figures = `${replies.length} replies of at most ${Math.max(...replies.map(r => r.rows))} rows; CPU per reply: median `
      + `${sorted[sorted.length >> 1].toFixed(1)} ms, 99th percentile ${p99.toFixed(1)} ms, largest ${largest.cpuMs.toFixed(1)} ms (${largest.rows} rows); `
      + `largest engine delay ${engineMs.toFixed(1)} ms, largest collector pause ${collectorMs.toFixed(1)} ms, largest stall not running ${notRunningMs.toFixed(1)} ms`
      + (worst === null ? '' : `; the delay that set the engine's: ${worst.delayMs.toFixed(1)} ms, ${worst.ranMs.toFixed(1)} ms of it on the CPU, ${worst.collectorMs.toFixed(1)} ms of it in collector pauses`);
    t.diagnostic(`reading ${stored} statements: ${figures}`);
    assert.ok(p99 <= REPLY_CPU_BOUND_MS, `the 99th-percentile reply of the page reader took at most ${REPLY_CPU_BOUND_MS} ms of the main thread's CPU (${figures})`);
    assert.ok(largest.cpuMs <= LOOP_DELAY_BOUND_MS, `the largest reply of the page reader took at most ${LOOP_DELAY_BOUND_MS} ms of the main thread's CPU (${figures})`);
    assert.ok(engineMs <= LOOP_DELAY_BOUND_MS, `the engine held the event loop at most ${LOOP_DELAY_BOUND_MS} ms at a time during the read (${figures})`);
  });
});

// S13d2: a typed array filled from an iterator (`.keys()`, `.values()`, `.entries()`) is walked in one go, which no slice can cut: the
// positional order `Uint32Array.from(sids.keys())` of LUBM 10's largest predicate held the event loop 55.7 ms during a load (59 ms for
// 500 000 rows, a counted loop 2.5 ms). Source only, so it needs no Mongo.
describe('a star load or fold fills no typed array from an iterator', () => {
  it('S13d2: no module of rdf/star builds a typed array from .keys(), .values() or .entries() in one go', async () => {
    const { readTrackedSources } = await import('./_sources.mjs');
    const { blankComments } = await import('./_strip-comments.mjs');
    const sources = readTrackedSources('server/src/rdf/star', { floor: 10 });
    const sites = [];
    for (const { file, text } of sources) {
      // Comments blanked in place, so a hit's line is the original's.
      const lines = blankComments(text).split('\n');
      const fromIterator = () => /\b(?:Uint8|Int8|Uint16|Int16|Uint32|Int32|Float32|Float64|BigInt64|BigUint64)Array\.from\(\s*[\w.$[\]!]+\.(?:keys|values|entries)\(\)/;
      lines.forEach((line, i) => { if (fromIterator().test(line)) sites.push(`${file}:${i + 1}: ${line.trim()}`); });
    }
    assert.deepEqual(sites, [], `a typed array filled from an iterator in one go:\n${sites.join('\n')}`);
  });
});

/** S13d5: how many times the 1.3 M-statement case's terms the dictionary case places. */
const DICTIONARY_SCALE = 6;

// S13d5: the dictionary of a load is placed a slice at a time, its table's copies and fills included. Needs server/dist, no Mongo.
describe('a star load places its dictionary a slice at a time', () => {
  it('S13d5: placing a dictionary of six times the 1.3 M-statement case\'s terms holds the event loop at most 50 ms of the engine\'s CPU at a time', async (t) => {
    const { loopHeldByEngine } = await import('./_star-path.mjs');
    const { DictionaryBuilder } = await import('../../server/dist/rdf/star/dictionary.js');
    const { yieldToEventLoop } = await import('../../server/dist/util/yield-to-event-loop.js');
    // The terms of the 1.3 M-statement case, in its shapes: subjects, names, e-mail addresses (every other subject), courses, departments.
    const builder = new DictionaryBuilder();
    let id = 0;
    const probes = new Map();
    for (let r = 0; r < DICTIONARY_SCALE; r++) {
      const U = `http://example.org/q961-s13d5/univ${r}#`;
      const add = (key) => { builder.add(++id, key); if (id % 99_991 === 0) probes.set(key, id); };
      for (let i = 0; i < HUGE_SUBJECTS; i++) {
        add(`I${U}person${i}`);
        // Each round's literals differ, so every key is once in the dictionary and a probe's id is its own.
        add(`L${JSON.stringify([`Person ${i} of ${r}`, '', ''])}`);
        if (i % 2 === 0) add(`L${JSON.stringify([`person${i}@univ${r}.example.org`, '', ''])}`);
      }
      for (let i = 0; i < 20_000; i++) add(`I${U}course${i}`);
      for (let i = 0; i < 1_000; i++) add(`I${U}dept${i}`);
    }
    const { result: dictionary, engineMs, collectorMs, notRunningMs, rawMs } = await loopHeldByEngine(() => builder.doneYielding(yieldToEventLoop));
    const figures = `largest engine delay ${engineMs.toFixed(1)} ms, largest collector pause ${collectorMs.toFixed(1)} ms, `
      + `largest stall not running ${notRunningMs.toFixed(1)} ms, largest delay ${rawMs.toFixed(1)} ms`;
    t.diagnostic(`placing ${id} terms: ${figures}`);
    assert.ok(probes.size > 0, 'the case probes some of its terms');
    for (const [key, at] of probes) assert.equal(dictionary.idOf(key), at, `the placed dictionary finds ${key} at its id`);
    assert.ok(engineMs <= LOOP_DELAY_BOUND_MS, `placing the dictionary held the event loop at most ${LOOP_DELAY_BOUND_MS} ms of the engine's CPU at a time (${figures})`);
  });
});
