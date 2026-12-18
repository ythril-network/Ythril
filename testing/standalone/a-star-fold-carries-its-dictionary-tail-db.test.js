/**
 * A star fold carries the base dictionary and its tail forward, and compacts the tail into a new base only past one eighth of the base's
 * terms (Q-961, slice S13h3; design s13h section 3, option a; `server/src/rdf/star/fold.ts`, `server/src/rdf/star/view-dictionary.ts`).
 *
 * ## The rules
 *
 * 1. **Equal to a fresh load, carried or compacted.** After each of 20 seeded folds (new subjects, numbers and tagged and plain labels,
 *    changed values, a write landing during one fold), the folded snapshot answers every read as a fresh load at its counter (subjects
 *    mapped through their term ids; term ids are the store's own, so they are compared as they are), and names, twins, canonical ids and
 *    literal values of every term as the fresh load does. In the first run the tail stays under its bound and grows at every fold, never
 *    compacted; in the second one fold's writes pass one eighth of the base's terms, and that fold compacts it (no tail carried), after
 *    which the tail grows again.
 * 2. **A tail term's bytes.** For every term the carried tail holds, the answer's byte writer (`answer-bytes.ts` `IdTerms`) reads the same
 *    value, tag or datatype and metered bytes as the decoded route (`termOf`, `termBytes`).
 * 3. **A new number in the tail passes a FILTER after two folds**, and it is in the tail (not compacted).
 * 4. **A fold's dictionary work is bounded in its new terms.** A fold whose overlay added k new terms to a base of N touches at most
 *    {@link ENTRIES_PER_NEW_TERM} * k dictionary entries (the entries added to a dictionary builder and the keys read from a built
 *    dictionary during the fold), not N.
 *
 * ## Seen red
 *
 * On a265b6975 (66335d7f4 with this spec: every fold rebuilds the dictionary from every term), all five cases fail. Both runs of case 1
 * answer as a fresh load at fold 0 and fail at `fold 0: the folded snapshot says how many tail terms it carries (tailTerms: undefined)`.
 * Case 2 fails at `the folded snapshot carries its tail (tailTerms: undefined)`. Case 3's FILTER passes there; it fails at `the new number
 * is in the carried tail (id 2568, tailTerms undefined)`; its FILTER line guards a carry that leaves out `literals.extended` (not run).
 * Case 4 fails at `the fold touched 5149 dictionary entries for 6 new terms over a base of 2572`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-fold-carries-its-dictionary-tail-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, evaluated, seeded } from './_star-evaluator.mjs';
import { applyRecords, recordStatements } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-fold-tail';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
/** The share of the base's terms past which a fold compacts the tail (design s13h section 3 a: one eighth). */
const COMPACT_SHARE = 8;
const FOLDS = 20;
/** Rule 4: the dictionary entries a fold may touch per new term (a builder add, a key read, a literal); far below a base of N. */
const ENTRIES_PER_NEW_TERM = 4;
const LIMITS = { spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 };
let sp;
let num1Datatype;
/** The overlay the applies of {@link S} are fed to, or `null`. */
let fed = null;

/** A snapshot cache of its own with the snapshot of {@link S} loaded and an overlay held beside it, fed every apply from here. */
async function heldOverlay() {
  const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
  const { StarOverlay } = await import('../../server/dist/rdf/star/overlay.js');
  const own = new SnapshotCache(() => LIMITS);
  const base = await own.load(S, { pageRows: 5_000 });
  own.holdOverlay(S, new StarOverlay(base));
  fed = { ingest: (event) => own.overlayOf(S)?.ingest(event) };
  return { own, base };
}

const freshLoad = async () => new (await import('../../server/dist/rdf/star/limits.js')).SnapshotCache(() => LIMITS).load(S, { pageRows: 5_000 });

/** The view of the held overlay at `writes`, which must be one. */
function viewOf(own, writes) {
  const view = own.overlayOf(S).viewAt(writes);
  assert.equal(typeof view, 'object', `the overlay has a view at ${writes}: ${String(view)}`);
  return view;
}

/** The predicates the index states now: every one a read is asked of. */
async function predicatesNow() {
  return [...new Set((await sp.d.col(`${S}_rdf_quads`).find({}, { projection: { p: 1 } }).toArray()).map(r => r.p))];
}

/**
 * Every answer of `x` (a snapshot or a view), subjects named by their term ids: for both readers the statement count, and per predicate
 * its (subject, object) pairs, its subjects and its numeric column; and per term id below the larger `size` its key, twin, canonical id
 * and literal value.
 */
function answersOf(x, predicates, size) {
  const out = { dictionary: [] };
  const named = (bm) => [...bm].map(sid => x.termOf(sid)).sort((a, b) => a - b);
  for (const files of [false, true]) {
    const read = x.read(files);
    const a = { statements: x.statements(files), pairs: {}, with: {}, numeric: {} };
    for (const p of predicates) {
      const { sids, objects } = read.pairs(p);
      a.pairs[p] = [...sids].map((sid, k) => `${x.termOf(sid)} ${objects[k]}`).sort();
      a.with[p] = named(read.subjectsWith(p));
      const column = read.numeric(p);
      a.numeric[p] = column ? named(column.between(-1e18, 1e18)) : [];
    }
    out[files ? 'files' : 'knowledge'] = a;
  }
  const d = x.dictionary;
  for (let id = 0; id < size; id++) out.dictionary.push([id, d.keyOf(id), d.keyOf(id) === null ? null : d.twinOf(id), d.keyOf(id) === null ? null : d.canonicalOf(id), x.literalOf(id)]);
  return out;
}

/** Assert `x` at counter `writes` answers as a fresh load at that counter. */
async function sameAsFresh(x, writes, label) {
  const fresh = await freshLoad();
  assert.equal(fresh.seq, writes, `${label}: the fresh load is at ${writes}`);
  const size = Math.max(fresh.dictionary.size, x.dictionary.size);
  assert.deepEqual(answersOf(x, await predicatesNow(), size), answersOf(fresh, await predicatesNow(), size), `${label}: answers as a fresh load at ${writes}`);
}

/**
 * `count` new product records `<prefix>-<n>`: each a new subject with its type, a new number for numeric 1 (`value(n)`), and a label in a
 * new text, tagged for odd n: three new terms each.
 */
function newProducts(prefix, count, value = (n) => 700_000 + n) {
  const subjectBase = sp.at('prod-0').replace(/\/prod-0$/, '');
  return Array.from({ length: count }, (_, n) => {
    const s = `I${subjectBase}/${prefix}-${n}`;
    return { kind: 'entity', id: `${prefix}-${n}`, statements: [
      [s, `I${sp.iri.productType}`, `I${sp.at(`ptype-${n % 3}`)}`],
      [s, `I${sp.iri.num1}`, `L${JSON.stringify([String(value(n)), num1Datatype, ''])}`],
      [s, `I${sp.iri.label}`, `L${JSON.stringify([`${prefix} label ${n}`, '', n % 2 ? 'nl' : ''])}`],
    ] };
  });
}

/** One existing product's numeric 2 set to another product's (a term the base holds): a change to statements the base holds. */
async function changeExisting(rand) {
  const [a, b] = [Math.floor(rand() * 90), Math.floor(rand() * 90)];
  const from = await recordStatements(sp.d, S, 'entity', `prod-${b}`);
  const to = await recordStatements(sp.d, S, 'entity', `prod-${a}`);
  const value = from.find(st => st[1] === `I${sp.iri.num2}`);
  if (value === undefined || to.length === 0) return;
  await applyRecords(sp.d, S, [{ kind: 'entity', id: `prod-${a}`, statements: [...to.filter(st => st[1] !== `I${sp.iri.num2}`), [to[0][0], `I${sp.iri.num2}`, value[2]]] }]);
}

/** The ids of the terms past `from`, up to `below`, that the store holds. */
async function termIdsBetween(from, below) {
  return (await sp.d.col(`${S}_rdf_terms`).find({ _id: { $gte: from, $lt: below } }, { projection: { _id: 1 } }).toArray()).map(t => t._id);
}

describe('a star fold carries its dictionary tail and compacts it past an eighth of the base', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-fold-tail', S);
    const applied = await import('../../server/dist/rdf/triple-index/applied.js');
    applied.onTripleIndexApplied((event) => { if (event.spaceId === S) fed?.ingest(event); });
    const num1 = (await recordStatements(sp.d, S, 'entity', 'prod-0')).find(st => st[1] === `I${sp.iri.num1}`) ?? assert.fail('prod-0 states numeric 1');
    num1Datatype = JSON.parse(num1[2].slice(1))[1];
    assert.ok(num1Datatype.startsWith(XSD), `numeric 1 is typed by XSD (${num1Datatype})`);
  });
  after(async () => { fed = null; await sp?.d.close(); });

  for (const compaction of [false, true]) {
    it(`after ${FOLDS} seeded folds the folded snapshot answers as a fresh load, ${compaction ? 'with one compaction among them' : 'its tail carried at every fold, never compacted'}`, async () => {
      const rand = seeded(compaction ? 13_983 : 13_981);
      const { own, base } = await heldOverlay();
      const baseTerms = base.dictionary.size;
      assert.ok(baseTerms > COMPACT_SHARE * 3 * (FOLDS + 2), `the base holds enough terms that ${FOLDS} folds of a few new terms stay under an eighth (${baseTerms})`);
      const compactAt = 10;
      let tail = 0;
      let compacted = 0;
      for (let i = 0; i < FOLDS; i++) {
        const prefix = `fold-${compaction ? 'c' : 'n'}-${i}`;
        // The compacting fold's writes pass one eighth of the base's terms; every other fold adds one new product (three terms).
        const count = compaction && i === compactAt ? Math.ceil(baseTerms / COMPACT_SHARE / 3) + 1 : 1;
        await applyRecords(sp.d, S, newProducts(prefix, count, (n) => 700_000 + (compaction ? 50_000 : 0) + i * 1_000 + n));
        await changeExisting(rand);
        const h = await applyRecords(sp.d, S, [{ kind: 'entity', id: `prod-${i}`, statements: await recordStatements(sp.d, S, 'entity', `prod-${i}`) }]);
        let during = null;
        const folded = await own.fold(S, { betweenSteps: async (step) => {
          // At fold 5 a write lands during the fold: the new overlay takes it after the swap.
          if (i !== 5 || step !== 'lists' || during !== null) return;
          during = await applyRecords(sp.d, S, newProducts(`${prefix}-during`, 1, (n) => 690_000 + n));
        } });
        assert.equal(folded.seq, h, `fold ${i}: the folded snapshot stands at the head it started from`);
        if (during === null) await sameAsFresh(folded, h, `fold ${i}`);
        else await sameAsFresh(viewOf(own, during), during, `fold ${i}, the write during it`);
        const carried = folded.tailTerms;
        assert.equal(typeof carried, 'number', `fold ${i}: the folded snapshot says how many tail terms it carries (tailTerms: ${String(carried)})`);
        if (carried <= tail) { compacted++; assert.equal(carried, 0, `fold ${i}: a compacted fold carries no tail (${carried})`); }
        // The tail is measured against the base alone: the dictionary holds the base and the tail (`size - carried` is the base's terms).
        else assert.ok(carried * COMPACT_SHARE <= folded.dictionary.size - carried, `fold ${i}: a carried tail stays within an eighth of the base (${carried} of a base of ${folded.dictionary.size - carried})`);
        tail = carried;
      }
      assert.equal(compacted, compaction ? 1 : 0, `${compacted} of ${FOLDS} folds compacted the tail`);
      assert.ok(tail > 0, `the last fold carries its tail (${tail})`);
    });
  }

  it('a tail term\'s cell, as the answer\'s byte writer reads it, is the decoded route\'s: value, tag or datatype, and metered bytes', async () => {
    const { IdTerms, CELL_IRI, CELL_PLAIN, CELL_TAGGED, CELL_TYPED } = await import('../../server/dist/rdf/star/answer-bytes.js');
    const { termBytes } = await import('../../server/dist/rdf/answer-size.js');
    const { own, base } = await heldOverlay();
    await applyRecords(sp.d, S, newProducts('bytes', 6, (n) => 800_000 + n));
    await own.fold(S);
    await applyRecords(sp.d, S, newProducts('bytes-2', 4, (n) => 810_000 + n));
    const folded = await own.fold(S);
    assert.ok(folded.tailTerms > 0, `the folded snapshot carries its tail (tailTerms: ${String(folded.tailTerms)})`);
    const ids = await termIdsBetween(base.dictionary.size, folded.dictionary.size);
    assert.ok(ids.length >= 30, `the tail holds the new terms (${ids.length})`);
    const cells = new IdTerms(folded.dictionary, ids.length);
    const shapes = new Set();
    for (const id of ids) {
      const slot = cells.slotOf(id);
      const term = folded.dictionary.termOf(id);
      const label = `tail term ${id} (${folded.dictionary.keyOf(id)})`;
      const shape = cells.shapes[slot];
      shapes.add(shape);
      assert.equal(cells.valueOf(slot), term.value, `${label}: its value`);
      assert.equal(cells.bytes[slot], termBytes(term), `${label}: its metered bytes`);
      if (shape === CELL_IRI) assert.equal(term.termType, 'NamedNode', `${label}: an IRI`);
      if (shape === CELL_TAGGED) assert.equal(cells.tags[slot], term.language, `${label}: its tag`);
      if (shape === CELL_TYPED) assert.equal(cells.tags[slot], term.datatype.value, `${label}: its datatype`);
      if (shape === CELL_PLAIN) assert.equal(term.datatype.value, `${XSD}string`, `${label}: a plain string`);
      if (cells.from[slot] >= 0) {
        const text = cells.texts[slot].toString('utf8', cells.from[slot], cells.to[slot]);
        assert.equal(shape === CELL_IRI ? text : JSON.parse(text), term.value, `${label}: the bytes the writer copies`);
      }
    }
    for (const shape of [CELL_IRI, CELL_PLAIN, CELL_TAGGED, CELL_TYPED]) assert.ok(shapes.has(shape), `the tail holds a cell of shape ${shape}`);
  });

  it('a new number that lands in the tail passes a FILTER after two folds', async () => {
    const { own } = await heldOverlay();
    const [record] = newProducts('filtered', 1, () => 9_876_543);
    await applyRecords(sp.d, S, [record]);
    await own.fold(S);
    await applyRecords(sp.d, S, newProducts('filtered-2', 1, () => 12));
    const folded = await own.fold(S);
    const text = `SELECT ?s WHERE { ?s <${sp.iri.num1}> ?v FILTER (?v > 9876500) }`;
    assert.deepEqual((await evaluated(folded, text)).rows, [[`I:${record.statements[0][0].slice(1)}`]], 'the FILTER keeps the new number');
    const id = folded.dictionary.idOf(record.statements[1][2]);
    assert.ok(id >= 0, 'the folded dictionary holds the new number');
    assert.ok(folded.tailTerms > 0 && id >= folded.dictionary.size - folded.tailTerms, `the new number is in the carried tail (id ${id}, tailTerms ${String(folded.tailTerms)})`);
  });

  it(`a fold whose overlay added k new terms to a base of N touches at most ${ENTRIES_PER_NEW_TERM} * k dictionary entries, not N`, async () => {
    const { DictionaryBuilder, TermDictionary } = await import('../../server/dist/rdf/star/dictionary.js');
    const { own, base } = await heldOverlay();
    const before = base.dictionary.size;
    await applyRecords(sp.d, S, newProducts('bounded', 2, (n) => 900_000 + n));
    const k = (await termIdsBetween(before, Number.MAX_SAFE_INTEGER)).length;
    assert.ok(k >= 6, `the writes added new terms (${k})`);
    let touched = 0;
    const add = DictionaryBuilder.prototype.add;
    const keyOf = TermDictionary.prototype.keyOf;
    DictionaryBuilder.prototype.add = function (...args) { touched++; return add.apply(this, args); };
    TermDictionary.prototype.keyOf = function (...args) { touched++; return keyOf.apply(this, args); };
    try {
      await own.fold(S);
    } finally {
      DictionaryBuilder.prototype.add = add;
      TermDictionary.prototype.keyOf = keyOf;
    }
    assert.ok(touched <= ENTRIES_PER_NEW_TERM * k, `the fold touched ${touched} dictionary entries for ${k} new terms over a base of ${before}`);
  });
});
