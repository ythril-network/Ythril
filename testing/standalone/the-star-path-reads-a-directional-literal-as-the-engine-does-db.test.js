/**
 * The star path reads a literal with a base direction (Q-1000) the way the existing engine reads it, through the real SPARQL door with
 * `sparql.starPath` `on` and `off` (Q-961: `server/src/rdf/star/plan.ts`).
 *
 * ## The rule
 *
 * `"text"@ar--rtl` is n3's language `ar` with the direction `rtl`; the index keys it as the one key `ar--rtl` (`languageKeyOf`). A plan
 * that kept the language alone looked up the key `ar` and found nothing. The star path answers the query (its phase `star` is named, so a
 * silent fall back to the engine cannot pass) with the row the engine answers, for a lower-case and an upper-case spelling of the tag.
 *
 * ## Seen red
 *
 * With the plan's constant built from the language alone, the star path answers no row where the engine answers the review.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-reads-a-directional-literal-as-the-engine-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Binary } from 'mongodb';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-direction';
const DIRECTED = 'a text read right to left';

describe('the star path answers a literal with a base direction as the engine does', { skip, timeout: 300_000 }, () => {
  let sp, review;
  before(async () => {
    sp = await openStarSpace('q961-direction', S);
    review = sp.at('rev-0');
    // The record form holds a tag with its direction as one key (`ar--rtl`, lower case): planted as the index writes it, before any snapshot loads.
    const terms = sp.d.col(`${S}_rdf_terms`);
    const quads = sp.d.col(`${S}_rdf_quads`);
    const store = await import('../../server/dist/rdf/triple-index/store.js');
    let top = (await terms.findOne({ _id: -1 })).top;
    const idOfKey = async (key) => {
      const have = await terms.findOne({ k: key });
      if (have) return have._id;
      await terms.insertOne({ _id: ++top, k: key });
      return top;
    };
    const s = await idOfKey(`I${review}`);
    const p = await idOfKey(`I${sp.iri.text}`);
    const o = await idOfKey(`L${JSON.stringify([DIRECTED, '', 'ar--rtl'])}`);
    await quads.insertOne({ _id: new Binary(store.packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
    await terms.updateOne({ _id: -1 }, { $set: { top } });
  });
  after(async () => { await sp?.d.close(); });

  it('a constant with a direction finds the statement on the star path and on the engine', async () => {
    const i = sp.iri;
    const asks = [
      ['lower case', `SELECT ?r ?d WHERE { ?r <${i.text}> "${DIRECTED}"@ar--rtl . ?r <${i.reviewDay}> ?d }`],
      ['upper case', `SELECT ?r ?d WHERE { ?r <${i.text}> "${DIRECTED}"@AR--RTL . ?r <${i.reviewDay}> ?d }`],
    ];
    const rowsOf = (r) => r.body.results.bindings.map(b => b.r.value).sort();
    setStarPath(sp.d, 'on');
    await untilSnapshotCurrent(sp.d, S, () => sp.d.sparqlPost(sp.readKey, S, asks[0][1]));
    const on = [];
    for (const [, text] of asks) on.push(await sp.d.sparqlPost(sp.readKey, S, text));
    setStarPath(sp.d, 'off');
    for (const [k, [name, text]] of asks.entries()) {
      const off = await sp.d.sparqlPost(sp.readKey, S, text);
      assert.equal(off.status, 200, `${name} (off): ${off.text.slice(0, 300)}`);
      assert.deepEqual(rowsOf(off), [review], `${name}: the engine finds the statement: ${off.text.slice(0, 400)}`);
      assert.equal(on[k].status, 200, `${name} (on): ${on[k].text.slice(0, 300)}`);
      assert.ok(answeredByStar(on[k]), `${name}: the star path answers: ${on[k].headers['server-timing']}`);
      assert.deepEqual(rowsOf(on[k]), rowsOf(off), `${name}: the star path finds what the engine finds`);
    }
  });
});
