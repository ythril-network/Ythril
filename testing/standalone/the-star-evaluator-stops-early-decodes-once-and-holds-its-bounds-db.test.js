/**
 * The star evaluator does no more work than its answer needs, and stops where the query's bounds say (Q-961, slice S4, contract rows 3, 5
 * and 6; `server/src/rdf/star/evaluate.ts`).
 *
 * ## The rules
 *
 * 1. **Rank columns.** ORDER BY on one star pattern's object with LIMIT and OFFSET walks that predicate's rank column (a rank per value in
 *    the order Comunica gives, ties equal) and stops after OFFSET plus LIMIT rows that pass every filter: it examines fewer rows than the
 *    query's candidates, and its answer is the slice of Comunica's whole ordered answer, tie-aware, ascending and descending.
 * 2. **Decode at the end.** Names are read from the dictionary once per answer, in one batched read, and only for the terms of the rows
 *    returned: a query whose filters the snapshot answers reads the dictionary once for decoding, never more ids than its rows hold.
 * 3. **Deadline.** A deadline already passed refuses with `sparql_timeout` (503) before any row; a deadline that passes while the evaluator
 *    walks refuses with it too, after some rows and before the last; the evaluator yields to the event loop while it walks.
 * 4. **Row cap.** A query that reads more statements than its cap refuses with `sparql_too_much_read` (413), as the stored-index path does.
 * 5. **No await per subject** (S11a). A star whose filters read no decoded term tests each row as it is bound and awaits only a test that
 *    answers with a promise: its promises grow by far less than one per candidate subject (measured by an async hook, beside the
 *    evaluator's own count of filter stages).
 * 6. **The row bound** (S11a). Given the door's row bound and no ORDER BY, the walk stops once the answer holds bound + 1 rows, counted
 *    after DISTINCT (distinct rows, never raw ones) and after OFFSET (offset + bound + 1): enough for the door to refuse it, and only those
 *    rows decoded. At a bound that holds the answer it answers whole. Under ORDER BY it binds every candidate.
 * 7. **Term ids** (S11b1). Asked for ids (`ids: true`, the door's ask), it reads no name: the answer's rows are term ids beside the
 *    snapshot's own dictionary, an unbound cell below zero, and `stats.decoded` still counts the distinct terms the answer names.
 * 8. **The columnar loop** (S11b2). A plain star (one branch, star patterns alone, no filter, OPTIONAL or ORDER BY) is answered by the
 *    columnar loop (`stats.columnar`), with the general loop's rows in its order and its counts (the same query with a filter that keeps
 *    every row is the general loop's), as Comunica answers it, over a bag and under DISTINCT; asked for ids, the ids name those rows.
 *    Every other shape (a filter, OPTIONAL, UNION, ORDER BY, a hop, an anchored pattern) is the general loop's. The loop keeps the stop
 *    at bound + 1 rows (offset + bound + 1, distinct rows under DISTINCT), answers or refuses `sparql_too_much_read` at each cap as the
 *    general loop does, reads the clock as often and is refused `sparql_timeout` at the same reading; without the files right it reads
 *    no file statement, as the general loop reads none.
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND). Rules 5 and 6 on 6d0e96496: `the walk made 11.00 promises per extra candidate subject (12178 over 1097
 * subjects, 438 over 30), not under a quarter`; `the walk bound 160 of 160 subjects, not bound + 1`; `the walk stopped early (160 of 160
 * subjects)` (DISTINCT); the ORDER BY case passed before (it guards that the stop is never taken there). Rule 7 on 3f408cc27: `no read of
 * names (1 batched reads)`. Rule 8 on b6091c66f: `a bag (a subject once per feature): the columnar loop answered (columnar: undefined)`;
 * `a filter: the general loop answered (columnar: undefined)`; `the columnar loop answered` (the stops); `files false: the columnar loop
 * answered` (rights).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-stops-early-decodes-once-and-holds-its-bounds-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, evaluatorModule, sameAnswer, unsliced, planOf, termText, generalTwin, RDFS_LABEL, RDF_TYPE } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-bounds';
let sp, snap, iri;

/** The snapshot's own dictionary with every read counted: the ids each `termsOf` call asked for. */
async function countedDictionary() {
  const real = snap.dictionary;
  const decodes = [];
  return {
    decodes,
    dictionary: { idsOf: (keys) => real.idsOf(keys), termsOf: (ids) => { decodes.push([...ids]); return real.termsOf(ids); } },
  };
}

/** The refusal `p` rejects with, or a failure when it answers. */
async function refusalOf(p) {
  try { await p; } catch (err) { return err; }
  return assert.fail('the evaluator answered where it must refuse');
}

describe('the star evaluator stops early, decodes once, and holds its deadline and cap', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-bounds', S);
    iri = sp.iri;
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  for (const [dir, offset, limit] of [['', 3, 5], ['DESC', 0, 7], ['', 0, 1]]) {
    it(`ORDER BY ${dir || 'ASC'} with OFFSET ${offset} LIMIT ${limit} walks the rank column and stops early`, async () => {
      const text = `SELECT ?product ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${iri.types[1]}> . ?product <${iri.num1}> ?n .
        FILTER (?n > 50) } ORDER BY ${dir}(?label) OFFSET ${offset} LIMIT ${limit}`;
      await evaluated(snap, text); // builds the rank column once
      const ours = await evaluated(snap, text);
      const theirs = await comunica(sp.d, sp.readKey, S, text);
      const whole = await comunica(sp.d, sp.readKey, S, unsliced(text));
      sameAnswer(ours, theirs, 'rank', { key: 1, offset, limit }, whole);
      assert.ok(whole.rows.length > offset + limit, 'the query has more rows than its slice');
      assert.ok(ours.stats.examined < whole.rows.length, `the walk examined ${ours.stats.examined} rows, fewer than the ${whole.rows.length} rows of the query`);
    });
  }

  it('names are read once per answer, for the returned rows only', async () => {
    const text = `SELECT ?product ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.num2}> ?n .
      FILTER (?n > 100) } ORDER BY ?label LIMIT 4`;
    await evaluated(snap, text);
    const { dictionary, decodes } = await countedDictionary();
    const ours = await evaluated(snap, text, { dictionary });
    assert.equal(ours.rows.length, 4, 'the answer has its four rows');
    assert.equal(decodes.length, 1, `one batched read of the dictionary, not ${decodes.length}`);
    assert.ok(decodes[0].length <= 8, `at most the eight terms of the rows returned, not ${decodes[0].length}`);
  });

  it('a deadline already passed refuses with sparql_timeout before any row', async () => {
    const err = await refusalOf(evaluated(snap, `SELECT ?p WHERE { ?p <${iri.feature}> ?f }`, { deadline: Date.now() - 1 }));
    assert.equal(err.code, 'sparql_timeout', `the refusal: ${err.code} ${err.message}`);
    assert.equal(err.status, 503);
  });

  it('a deadline that passes during the walk refuses with sparql_timeout, and the walk yields to the event loop', async () => {
    const text = `SELECT ?p ?f ?g WHERE { ?p <${iri.feature}> ?f . ?p <${iri.feature}> ?g }`;
    const all = await evaluated(snap, text);
    const { YIELD_EVERY } = await evaluatorModule();
    assert.ok(all.stats.work > 3 * YIELD_EVERY, `the query reads and binds more than three yields' work (${all.stats.work})`);
    let ticks = 0;
    let ticking = true;
    const tick = () => { ticks++; if (ticking) setImmediate(tick); };
    setImmediate(tick);
    const { evaluateStar } = await evaluatorModule();
    const { planOf } = await import('./_star-evaluator.mjs');
    const plan = await planOf(text);
    const deadline = Date.now() + 60_000;
    // The evaluator's clock: real until it has been read 3 times, then past the deadline.
    let reads = 0;
    const now = () => (++reads > 3 ? deadline + 1 : Date.now());
    const err = await refusalOf(evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline, now }));
    assert.equal(err.code, 'sparql_timeout', `the refusal: ${err.code} ${err.message}`);
    // The dictionary is the snapshot's own, in memory (S4b): no read of the store turns the event loop in the measured run.
    await evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline });
    const before = ticks;
    await evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline });
    ticking = false;
    assert.ok(ticks - before >= 2, `the event loop turned while the evaluator walked (${ticks - before} turns)`);
  });

  it('a query reading more statements than its cap refuses with sparql_too_much_read', async () => {
    const err = await refusalOf(evaluated(snap, `SELECT ?p ?f WHERE { ?p <${iri.feature}> ?f }`, { cap: 10 }));
    assert.equal(err.code, 'sparql_too_much_read', `the refusal: ${err.code} ${err.message}`);
    assert.equal(err.status, 413);
  });

  it('a star with no filter awaits no filter stage per subject: its promises grow by far less than one per candidate', async () => {
    const { evaluateStar } = await evaluatorModule();
    const { planOf } = await import('./_star-evaluator.mjs');
    const big = await planOf(`SELECT ?s ?t WHERE { ?s <${iri.type}> ?t }`);
    const small = await planOf(`SELECT ?s ?t WHERE { ?s <${iri.type}> ?t . ?s <${iri.productType}> <${iri.types[0]}> }`);
    const run = (plan) => evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline: Date.now() + 60_000 });
    await run(big); // compiles the filters and warms the snapshot's columns
    await run(small);
    const a = await promisesDuring(() => run(big));
    const b = await promisesDuring(() => run(small));
    const [n, m] = [a.answer.stats.examined, b.answer.stats.examined];
    assert.ok(n - m > 200, `the wide star binds over 200 more subjects than the narrow one (${n} against ${m})`);
    const perSubject = (a.promises - b.promises) / (n - m);
    assert.ok(perSubject < 0.25, `the walk made ${perSubject.toFixed(2)} promises per extra candidate subject (${a.promises} over ${n} subjects, ${b.promises} over ${m}), not under a quarter`);
    assert.ok(a.answer.stats.flushes <= Math.ceil(n / 1_024) + 1, `${a.answer.stats.flushes} filter stages over ${n} candidates, at most ${Math.ceil(n / 1_024) + 1}`);
  });

  // The row bound (S11a): `bound` is the door's row bound; without ORDER BY the walk stops once the answer holds bound + 1 rows after
  // DISTINCT and OFFSET, enough for the door to refuse it, and decodes only those.
  const days = () => `SELECT ?r ?d WHERE { ?r <${iri.reviewDay}> ?d }`;

  it('past the row bound the walk stops at bound + 1 answer rows; at a bound that holds the answer it answers whole', async () => {
    const whole = await evaluated(snap, days());
    assert.equal(whole.stats.examined, whole.rows.length, 'each review states one day (one row per subject)');
    assert.ok(whole.rows.length > 50, `the answer holds over 50 rows (${whole.rows.length})`);
    const cut = await evaluated(snap, days(), { bound: 10 });
    assert.equal(cut.stats.examined, 11, `the walk bound ${cut.stats.examined} of ${whole.stats.examined} subjects, not bound + 1`);
    assert.equal(cut.stats.rows, 11, `rows bound: ${cut.stats.rows}`);
    assert.equal(cut.rows.length, 11, 'the answer holds bound + 1 rows, enough for the door to refuse it');
    assert.ok(cut.stats.decoded <= 22, `names decoded for the bound + 1 rows only (${cut.stats.decoded})`);
    const pool = whole.rows.map(r => JSON.stringify(r));
    for (const r of cut.rows) assert.ok(pool.includes(JSON.stringify(r)), `the row ${JSON.stringify(r)} is one of the whole answer`);
    for (const bound of [whole.rows.length, whole.rows.length - 1]) {
      const held = await evaluated(snap, days(), { bound });
      assert.equal(held.rows.length, whole.rows.length, `bound ${bound}: every row of the answer (${held.rows.length} of ${whole.rows.length})`);
      sameAnswer(held, whole, `bound ${bound}`);
    }
  });

  it('answering with term ids (S11b1), it reads no name: the rows are ids beside the snapshot\'s dictionary, and decoded counts the terms named', async () => {
    const text = `SELECT ?review ?d ?r1 WHERE { ?review <${iri.reviewDay}> ?d . OPTIONAL { ?review <${iri.rating1}> ?r1 } }`;
    const { evaluateStar } = await evaluatorModule();
    const plan = await planOf(text);
    const run = (opts) => evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline: Date.now() + 60_000, ...opts });
    const terms = await run({});
    const { dictionary, decodes } = await countedDictionary();
    const ids = await run({ dictionary, ids: true });
    assert.equal(decodes.length, 0, `no read of names (${decodes.length} batched reads)`);
    assert.ok(ids.ids, 'the answer carries its term ids');
    assert.equal(ids.ids.dictionary, snap.dictionary, 'beside the snapshot\'s own dictionary');
    const width = ids.variables.length;
    assert.equal(ids.ids.rows, terms.rows.length, 'one id row per row of the answer');
    assert.equal(ids.ids.cells.length, ids.ids.rows * width, 'one cell per variable of each row');
    assert.equal(ids.rows.length, 0, 'no decoded row');
    const named = new Set();
    const decodedRows = [];
    for (let r = 0; r < ids.ids.rows; r++) {
      const row = [];
      for (let c = 0; c < width; c++) {
        const id = ids.ids.cells[r * width + c];
        if (id >= 0) named.add(id);
        row.push(termText(id >= 0 ? snap.dictionary.termOf(id) : undefined));
      }
      decodedRows.push(row);
    }
    assert.deepEqual(decodedRows, terms.rows.map(r => r.map(termText)), 'the ids name the terms of the decoded answer, row by row');
    assert.ok(decodedRows.some(r => r[2] === '-'), 'an unbound cell is an id below zero');
    assert.equal(ids.stats.decoded, named.size, `decoded counts the terms the answer names (${ids.stats.decoded} of ${named.size})`);
    assert.equal(terms.stats.decoded, named.size, 'as the decoding answer counts them');
  });

  it('with DISTINCT the stop counts distinct answer rows, never raw rows; with OFFSET it is offset + bound + 1', async () => {
    const distinct = `SELECT DISTINCT ?d WHERE { ?r <${iri.reviewDay}> ?d }`;
    const whole = await evaluated(snap, distinct);
    assert.ok(whole.stats.examined > whole.rows.length + 20, `the bag holds duplicates (${whole.stats.examined} subjects, ${whole.rows.length} distinct days)`);
    const cut = await evaluated(snap, distinct, { bound: 10 });
    assert.ok(cut.stats.examined < whole.stats.examined, `the walk stopped early (${cut.stats.examined} of ${whole.stats.examined} subjects)`);
    assert.equal(cut.rows.length, 11, 'bound + 1 distinct rows');
    assert.equal(new Set(cut.rows.map(r => JSON.stringify(r))).size, 11, 'the 11 rows are distinct');
    // A stop that counted raw rows would end at bound + 1 subjects and cut the answer short of its distinct rows.
    const held = await evaluated(snap, distinct, { bound: whole.rows.length });
    sameAnswer(held, whole, 'DISTINCT at a bound of its distinct rows');

    const offset = await evaluated(snap, `${days()} OFFSET 5`, { bound: 10 });
    assert.equal(offset.stats.examined, 16, `with OFFSET 5 the walk bound ${offset.stats.examined} subjects, not offset + bound + 1`);
    assert.equal(offset.rows.length, 11, 'bound + 1 rows after the offset');
  });

  it('with ORDER BY the walk never stops at the bound: the whole answer is ordered first', async () => {
    const whole = await evaluated(snap, `${days()} ORDER BY ?d`);
    const bounded = await evaluated(snap, `${days()} ORDER BY ?d`, { bound: 10 });
    assert.equal(bounded.stats.examined, whole.stats.examined, 'every candidate bound');
    assert.deepEqual(bounded.rows.map(r => r[1]), whole.rows.map(r => r[1]), 'the whole answer, in order');
  });

  // S11b2: the columnar loop. `generalTwin` adds a filter that keeps every row, so the same query leaves the loop's shape.
  const plainStars = () => [
    ['a bag (a subject once per feature)', `SELECT ?p WHERE { ?p <${iri.feature}> ?f }`, 'p'],
    ['two bindings and a constant', `SELECT ?p ?f ?l WHERE { ?p <${iri.feature}> ?f . ?p <${RDFS_LABEL}> ?l . ?p <${iri.productType}> <${iri.types[0]}> }`, 'p'],
    ['DISTINCT over one column', `SELECT DISTINCT ?p WHERE { ?p <${iri.feature}> ?f }`, 'p'],
    ['DISTINCT over two columns', `SELECT DISTINCT ?t ?f WHERE { ?p <${iri.productType}> ?t . ?p <${iri.feature}> ?f }`, 'p'],
    ['OFFSET and LIMIT', `SELECT ?p ?f WHERE { ?p <${iri.feature}> ?f } OFFSET 7 LIMIT 13`, 'p'],
  ];

  it('S11b2: a plain star is answered by the columnar loop, row for row and read for read as the general loop, as ids too', async () => {
    const { evaluateStar } = await evaluatorModule();
    for (const [label, text, v] of plainStars()) {
      const ours = await evaluated(snap, text);
      const general = await evaluated(snap, generalTwin(text, v));
      assert.equal(ours.stats.columnar, true, `${label}: the columnar loop answered (columnar: ${ours.stats.columnar})`);
      assert.equal(general.stats.columnar, false, `${label}: the twin with a filter took the general loop`);
      assert.deepEqual(ours.rows, general.rows, `${label}: the rows, in order`);
      for (const k of ['examined', 'rows', 'read', 'work', 'decoded']) assert.equal(ours.stats[k], general.stats[k], `${label}: stats.${k}`);
      if (/\bOFFSET\b/.test(text)) {
        // An unordered slice is a slice of each engine's own order: each row is one of Comunica's whole answer, each as often at most.
        const pool = (await comunica(sp.d, sp.readKey, S, unsliced(text))).rows.map(r => JSON.stringify(r));
        for (const r of ours.rows) {
          const at = pool.indexOf(JSON.stringify(r));
          assert.ok(at >= 0, `${label}: the row ${JSON.stringify(r)} is one of Comunica's whole answer`);
          pool.splice(at, 1);
        }
      } else {
        sameAnswer(ours, await comunica(sp.d, sp.readKey, S, text), label);
      }
      const ids = await evaluateStar(await planOf(text), snap, { files: false, cap: 1_000_000, deadline: Date.now() + 60_000, ids: true });
      const width = ids.variables.length;
      const fromIds = Array.from({ length: ids.ids.rows }, (_, r) => Array.from({ length: width }, (_, c) => {
        const id = ids.ids.cells[r * width + c];
        return termText(id >= 0 ? snap.dictionary.termOf(id) : undefined);
      }));
      assert.deepEqual(fromIds, ours.rows, `${label}: the ids name the rows`);
      assert.equal(ids.stats.columnar, true, `${label}: asked for ids, the columnar loop answered`);
    }
    const bag = await evaluated(snap, plainStars()[0][1]);
    const distinct = await evaluated(snap, plainStars()[2][1]);
    assert.ok(new Set(bag.rows.map(r => r[0])).size < bag.rows.length, 'the bag repeats a subject');
    assert.equal(distinct.rows.length, new Set(bag.rows.map(r => r[0])).size, 'DISTINCT keeps each subject once');
  });

  it('S11b2: a plan outside the shape takes the general loop: a filter, OPTIONAL, UNION, ORDER BY, a hop, an anchored pattern', async () => {
    const outside = [
      ['a filter', `SELECT ?r ?d WHERE { ?r <${iri.reviewDay}> ?d FILTER (?d > 10) }`],
      ['OPTIONAL', `SELECT ?r ?d ?x WHERE { ?r <${iri.reviewDay}> ?d OPTIONAL { ?r <${iri.rating1}> ?x } }`],
      ['UNION', `SELECT ?p ?v WHERE { { ?p <${iri.num1}> ?v } UNION { ?p <${iri.num2}> ?v } }`],
      ['ORDER BY', `${days()} ORDER BY ?d`],
      ['a hop', `SELECT ?r ?who ?friend WHERE { ?r <${iri.reviewer}> ?who . ?who <${iri.knows}> ?friend }`],
      ['an anchored pattern', `SELECT ?p ?f WHERE { <${sp.at('prod-0')}> <${iri.feature}> ?f . ?p <${iri.feature}> ?f }`],
    ];
    for (const [label, text] of outside) {
      const ours = await evaluated(snap, text);
      assert.equal(ours.stats.columnar, false, `${label}: the general loop answered (columnar: ${ours.stats.columnar})`);
      assert.ok(ours.rows.length > 0, `${label}: the query has rows`);
      const theirs = await comunica(sp.d, sp.readKey, S, label === 'ORDER BY' ? unsliced(text) : text);
      sameAnswer(ours, theirs, label);
    }
  });

  it('S11b2: the columnar loop keeps the stop, the read cap and the deadline\'s cadence of the general loop', async () => {
    const whole = await evaluated(snap, days());
    const cut = await evaluated(snap, days(), { bound: 10 });
    assert.equal(cut.stats.columnar, true, 'the columnar loop answered');
    assert.equal(cut.stats.examined, 11, `at row bound 10 it binds 11 rows (${cut.stats.examined} subjects)`);
    assert.equal(cut.rows.length, 11, 'bound + 1 rows');
    const offset = await evaluated(snap, `${days()} OFFSET 5`, { bound: 10 });
    assert.equal(offset.stats.examined, 16, `with OFFSET 5 the stop is offset + bound + 1 (${offset.stats.examined})`);
    const distinctText = `SELECT DISTINCT ?d WHERE { ?r <${iri.reviewDay}> ?d }`;
    const distinct = await evaluated(snap, distinctText, { bound: 10 });
    assert.equal(distinct.stats.columnar, true, 'DISTINCT: the columnar loop answered');
    assert.equal(new Set(distinct.rows.map(r => JSON.stringify(r))).size, 11, 'under DISTINCT it counts 11 distinct rows');
    assert.deepEqual(distinct.rows, (await evaluated(snap, generalTwin(distinctText, 'r'), { bound: 10 })).rows, 'DISTINCT: the general loop\'s rows');
    assert.ok(whole.stats.examined > 16, 'the answer is longer than the stops');

    const wide = `SELECT ?p ?f ?g WHERE { ?p <${iri.feature}> ?f . ?p <${iri.feature}> ?g }`;
    const all = await evaluated(snap, wide);
    assert.equal(all.stats.columnar, true, 'the wide star takes the columnar loop');
    for (const cap of [all.stats.read, all.stats.read - 1, 10]) {
      const outcome = async (text) => evaluated(snap, text, { cap }).then(a => `answered ${a.rows.length}`, e => `${e.status} ${e.code} ${e.message}`);
      const [ours, general] = [await outcome(wide), await outcome(generalTwin(wide, 'p'))];
      assert.equal(ours, general, `cap ${cap} of ${all.stats.read}: refused or answered as the general loop`);
      assert.equal(ours.startsWith('answered'), cap === all.stats.read, `cap ${cap}: ${ours}`);
    }
    // The deadline is read by the same clock at the same work: as often in a whole run, and refused at the same reading.
    const clocked = async (text, past) => {
      let reads = 0;
      const deadline = Date.now() + 60_000;
      const now = () => (++reads > past ? deadline + 1 : Date.now());
      const outcome = await evaluated(snap, text, { now, deadline }).then(a => `answered ${a.rows.length}`, e => e.code);
      return { reads, outcome };
    };
    const [ours, general] = [await clocked(wide, Infinity), await clocked(generalTwin(wide, 'p'), Infinity)];
    assert.ok(ours.reads > 3, `the clock is read during the walk (${ours.reads})`);
    assert.deepEqual(ours, general, 'the clock is read as often as the general loop reads it');
    const late = [await clocked(wide, 3), await clocked(generalTwin(wide, 'p'), 3)];
    assert.deepEqual(late[0], late[1], 'past the deadline at the same reading, refused alike');
    assert.equal(late[0].outcome, 'sparql_timeout', 'refused sparql_timeout');
  });

  it('S11b2: without the files right the columnar loop reads the K layer alone, as the general loop does', async () => {
    assert.ok(sp.fileRows.length > 0, 'the space has statements only file records state');
    const fileOnly = `SELECT ?f ?v WHERE { ?f <${sp.keyOf(sp.fileRows[0].p).slice(1)}> ?v }`;
    const typed = `SELECT ?s ?t WHERE { ?s <${RDF_TYPE}> ?t }`;
    for (const text of [fileOnly, typed]) {
      for (const files of [false, true]) {
        const ours = await evaluated(snap, text, { files });
        const general = await evaluated(snap, generalTwin(text, text === typed ? 's' : 'f'), { files });
        assert.equal(ours.stats.columnar, true, `files ${files}: the columnar loop answered`);
        assert.deepEqual(ours.rows, general.rows, `files ${files}: the general loop's rows\n${text}`);
      }
    }
    assert.equal((await evaluated(snap, fileOnly, { files: false })).rows.length, 0, 'nothing of a file statement without the files right');
    assert.ok((await evaluated(snap, fileOnly, { files: true })).rows.length > 0, 'the file statements with it');
  });
});

/** The promises created while `fn` runs (every async call and every await of a promise makes at least one), and its answer. */
async function promisesDuring(fn) {
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === 'PROMISE') promises++; } });
  hook.enable();
  let answer;
  try {
    answer = await fn();
  } finally {
    hook.disable();
  }
  return { promises, answer };
}
