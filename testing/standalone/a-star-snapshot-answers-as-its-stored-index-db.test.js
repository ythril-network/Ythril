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
    d = await openSparqlDoors({ suite: 'q961-snap', spaces: [{ id: S, meta: rdfMeta(S) }], monitorCommands: true });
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
});
