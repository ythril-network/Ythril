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
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-stops-early-decodes-once-and-holds-its-bounds-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, evaluatorModule, sameAnswer, unsliced } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-bounds';
let sp, snap, iri;

/** The space's own dictionary with every read counted: the ids each `termsOf` call asked for. */
async function countedDictionary(deadline) {
  const { spaceDictionary } = await evaluatorModule();
  const real = spaceDictionary(S, deadline);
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
    const { dictionary, decodes } = await countedDictionary(Date.now() + 60_000);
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
    const { evaluateStar, spaceDictionary } = await evaluatorModule();
    const { planOf } = await import('./_star-evaluator.mjs');
    const plan = await planOf(text);
    const deadline = Date.now() + 60_000;
    const dictionary = spaceDictionary(S, deadline);
    // The evaluator's clock: real until it has been read 3 times, then past the deadline.
    let reads = 0;
    const now = () => (++reads > 3 ? deadline + 1 : Date.now());
    const err = await refusalOf(evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline, dictionary, now }));
    assert.equal(err.code, 'sparql_timeout', `the refusal: ${err.code} ${err.message}`);
    // The dictionary's answers held in memory after a first run, so no read of the store turns the event loop in the measured run.
    const held = new Map();
    const memo = (name, fn) => (arg) => {
      const key = `${name}:${JSON.stringify([...arg])}`;
      if (!held.has(key)) held.set(key, fn(arg));
      return held.get(key);
    };
    const inMemory = { idsOf: memo('ids', (k) => dictionary.idsOf(k)), termsOf: memo('terms', (i) => dictionary.termsOf(i)) };
    await evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline, dictionary: inMemory });
    const before = ticks;
    await evaluateStar(plan, snap, { files: false, cap: 1_000_000, deadline, dictionary: inMemory });
    ticking = false;
    assert.ok(ticks - before >= 2, `the event loop turned while the evaluator walked (${ticks - before} turns)`);
  });

  it('a query reading more statements than its cap refuses with sparql_too_much_read', async () => {
    const err = await refusalOf(evaluated(snap, `SELECT ?p ?f WHERE { ?p <${iri.feature}> ?f }`, { cap: 10 }));
    assert.equal(err.code, 'sparql_too_much_read', `the refusal: ${err.code} ${err.message}`);
    assert.equal(err.status, 413);
  });
});
