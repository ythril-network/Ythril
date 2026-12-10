/**
 * Recall's lexical channel costs what its query's rare words match, never what its common ones match (bundle-29, Q-105, U2).
 *
 * ## The rule
 *
 * MongoDB's `$text` fetches every document a query token matches before it sorts and limits (`TEXT_OR`; bundle-29 probe run1/run2:
 * docsExamined equals the matches), so one common word made a recall read the whole space: "NMK-1234 widget" took 1 499 ms at 40 000
 * records against 13 ms at 4 000. `lexicalSearch` therefore reads each query word's document count up to a ceiling C
 * (`LEXICAL_TERM_DF_CEILING`, a counted limit that examines at most C documents) and sends the store only the words below it:
 *
 *  1. at 40 000 records, a query whose identifier is rare and whose other words are common returns the same top hit, and the store
 *     examines at most C documents per query word plus the documents the kept words match;
 *  2. a word in C - 1 documents is kept, a word in C documents is dropped;
 *  3. a query of only common words answers `[]` (no lexical opinion, so recall keeps the vector order), never an error;
 *  4. a collection with fewer than C documents is searched as before, with no count sent first.
 *
 * ## How it is observed
 *
 * By the store's own profiler on the harness database: every operation on the collection while one `lexicalSearch` runs, and its
 * `docsExamined`. The bound is written from C and the seed, never read from the code's own plan.
 *
 * ## Seen red
 *
 * On 566582714 the one `$text` query examines every document "nmk" and "widget" match (40 000), the module exports no ceiling, and the
 * query of common words answers the first records of the space.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-common-token-does-not-cost-the-space-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SUITE = 'lexical_df';
const BIG = 'dfbig';
const SMALL = 'dfsmall';
const N = 40_000;

let mongo, lex, C;

/**
 * Every profiled operation on `coll` while `fn` runs: `{ op, docsExamined, isCount }`. The profiler writes an operation's entry as the
 * operation ends, so the read waits until `settled(ops)` says the search's last operation is in.
 *
 * A profile that never settles is measured again, up to `tries` times, each try with its own `since` and its own `ops`, so no answer mixes
 * two runs' operations: main run 48497440770 held two of a search's three word counts after 5 s, while the search sends all three
 * (`lexical-search.ts`, `Promise.all`) and keeps no cache, so an entry the profiler did not write cost the run, not the search (cause
 * unproven). `fn` is a read, so a second measurement is the same measurement; a search that really sends fewer operations fails every try,
 * and the last try's message names what its profile held.
 */
async function profiledDuring(coll, fn, settled, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    const since = new Date();
    const value = await fn();
    let ops = [];
    try {
      await waitFor(async () => {
        ops = (await mongo.getDb().collection('system.profile')
          .find({ ns: `${mongo.getDb().databaseName}.${coll}`, ts: { $gte: since } }).toArray())
          .map(o => ({ op: o.op, docsExamined: o.docsExamined ?? 0,
            // A frequency probe is a counting command that carries a `$text` query; `estimatedDocumentCount` reads metadata and is none.
            isCount: o.op === 'command' && JSON.stringify(o.command ?? {}).includes('"$text"') }));
        return settled(ops);
      }, 5_000, 20, () => `the profile of ${coll} holds ${JSON.stringify(ops)}, not the search's last operation (try ${attempt} of ${tries})`);
      return { value, ops };
    } catch (err) {
      if (attempt >= tries) throw err;
    }
  }
}
/** The search sent its `$text` find. */
const findIn = (ops) => ops.some(o => o.op === 'query');
/** The search counted `n` words. */
const countsIn = (n) => (ops) => ops.filter(o => o.isCount).length >= n;

describe('a common token does not cost the space', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo(SUITE);
    lex = await import('../../server/dist/brain/lexical-search.js');
    C = lex.LEXICAL_TERM_DF_CEILING;
    const big = mongo.col(`${BIG}_entities`);
    // "keptword" sits in C - 1 records and "droppedword" in C (read from the module, so the threshold is the shipped one; until it
    // exists they sit in none, and case 2 says so).
    const kept = Number.isInteger(C) ? C - 1 : 0;
    const dropped = Number.isInteger(C) ? C : 0;
    for (let i = 0; i < N; i += 5_000) {
      await big.insertMany(Array.from({ length: Math.min(5_000, N - i) }, (_, j) => {
        const n = i + j;
        const extra = `${n < kept ? ' keptword' : ''}${n >= N - dropped ? ' droppedword' : ''}`;
        return { _id: `e${String(n).padStart(6, '0')}`, spaceId: BIG, matchedText: `record ${n} catalogue part NMK-${n} widget${extra}` };
      }), { ordered: false });
    }
    await big.createIndex({ matchedText: 'text' }, { name: 'lexical_text' });
    const small = mongo.col(`${SMALL}_entities`);
    await small.insertMany(Array.from({ length: 30 }, (_, n) => ({ _id: `s${n}`, spaceId: SMALL, matchedText: `small record ${n} widget` })));
    await small.createIndex({ matchedText: 'text' }, { name: 'lexical_text' });
    await mongo.getDb().command({ profile: 2 });
  });

  after(async () => {
    try { await mongo?.getDb().command({ profile: 0 }); } catch { /* the database goes with the harness */ }
    await closeTestMongo();
  });

  it('the module states its ceiling, under the space size the case seeds', () => {
    assert.ok(Number.isInteger(C) && C > 1 && C < N / 4, `LEXICAL_TERM_DF_CEILING is ${C}: no ceiling bounds the lexical channel`);
  });

  it('a rare identifier beside common words: same top hit, at most C per word plus the kept matches examined', async () => {
    const { value, ops } = await profiledDuring(`${BIG}_entities`, () => lex.lexicalSearch(BIG, 'entity', 'NMK-1234 widget', 20), findIn);
    assert.equal(value[0]?._id, 'e001234', `the top hit is ${value[0]?._id}: dropping the common words lost the record the identifier names`);
    const examined = ops.reduce((n, o) => n + o.docsExamined, 0);
    const words = 3; // nmk, 1234, widget
    const bound = (Number.isInteger(C) ? C : 0) * words + 1;
    assert.ok(examined <= bound, `the store examined ${examined} documents for one lexical search, over the bound ${bound} (C x ${words} words + 1 match)`);
  });

  it('a word in C - 1 documents is kept, a word in C documents is dropped', async () => {
    assert.ok(Number.isInteger(C), 'no ceiling exported');
    const kept = await lex.lexicalSearch(BIG, 'entity', 'keptword', 20);
    assert.equal(kept.length, 20, 'a word below the ceiling must still rank');
    const dropped = await lex.lexicalSearch(BIG, 'entity', 'droppedword', 20);
    assert.deepEqual(dropped, [], 'a word at the ceiling must not be sent');
  });

  it('a query of only common words answers [] (the vector order stands), never an error', async () => {
    const { value, ops } = await profiledDuring(`${BIG}_entities`, () => lex.lexicalSearch(BIG, 'entity', 'catalogue widget part', 20), countsIn(3));
    assert.deepEqual(value, [], 'a query of common words ranked records by words every record holds');
    const examined = ops.reduce((n, o) => n + o.docsExamined, 0);
    assert.ok(examined <= (Number.isInteger(C) ? C : 0) * 3, `${examined} documents examined to learn every word is common`);
  });

  it('a collection under the ceiling is searched as before, with no count sent first', async () => {
    const { value, ops } = await profiledDuring(`${SMALL}_entities`, () => lex.lexicalSearch(SMALL, 'entity', 'widget record 7', 20), findIn);
    assert.equal(value[0]?._id, 's7');
    assert.deepEqual(ops.filter(o => o.isCount), [], 'a small collection paid for a frequency probe');
  });

  it('lexicalTokens splits as the text index does: letters and digits, lower-cased, distinct, at most 16', () => {
    assert.equal(typeof lex.lexicalTokens, 'function', 'no lexicalTokens exported');
    assert.deepEqual(lex.lexicalTokens('NMK-240C nmk Größe'), ['nmk', '240c', 'größe']);
    assert.deepEqual(lex.lexicalTokens('  -- '), []);
    assert.equal(lex.lexicalTokens(Array.from({ length: 17 }, (_, i) => `w${i}`).join(' ')).length, 16);
  });
});
