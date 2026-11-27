/**
 * The setting `sparql.starPath` decides who answers a SPARQL query, and whoever answers, the answer and its refusals are the existing
 * engine's (Q-961, slice S2, contract rows 4, 5 and 6; `server/src/rdf/star/engine.ts`, `server/src/rdf/sparql-answer.ts`).
 *
 * ## The rules
 *
 * 1. **`off` (the default) never calls the star path (row 4):** a star query is answered by the existing engine, and no snapshot is loaded
 *    or held.
 * 2. **`shadow` answers from the existing engine and counts a difference (row 4):** a query whose two answers agree counts nothing; a
 *    statement planted in the index under the counter (so the snapshot does not hold it) is in the answer, and the difference counter
 *    `ythril_sparql_shadow_differences_total` rises by one. No shadow answer names the `star` phase.
 * 3. **`on` falls back exactly (row 4):** a query the router refuses (a variable predicate on a constant subject), and a star query while no snapshot is held,
 *    are answered by the existing engine with the rows `off` answers.
 * 4. **One shape whoever answers (row 5):** for each BSBM star query, fifty draws each, the star path answers (its `star` phase) with the
 *    variables `off` answers and rows `off` could give (tie-aware for an ordered slice, `sameAnswer`), the same Content-Type, and the same
 *    phases besides `star`; the CSV and TSV answers have the same header and line count.
 * 5. **The same refusals (row 6):** a row cap (`limit=3`), the index read cap (`sparql.maxIndexRowsRead`) and the deadline
 *    (`sparql.timeoutMs`) each refuse on the star path with the status and body `off` answers.
 *
 * ## Seen red
 *
 * On effb5986b (no star path): rule 1 fails at the import of `server/dist/rdf/star/engine.js` (ERR_MODULE_NOT_FOUND); rules 2 to 5 at
 * their first setting of the mode, which the config refuses (`sparql has an unknown key "starPath"`).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-as-the-existing-engine-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL, RDF_TYPE, termText, sameAnswer, unsliced, seeded, bsbmTemplates, bsbmDraw, bsbmFacts, BSBM_STAR_QUERIES } from './_star-evaluator.mjs';
import { setStarPath, setSparql, phasesOf, answeredByStar, untilSnapshotCurrent, answered, rowsOf, starEngine } from './_star-path.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { Binary } = requireServer('mongodb');

const skip = await mongoSkipReason();
const S = 'q961-path-same';
const DRAWS = 50;
let sp, facts;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
/** An answer as `comunica` (`_star-evaluator.mjs`) reads one: the variables, and each row's terms as text. */
const asRows = (r) => ({ variables: r.body.head.vars, rows: r.body.results.bindings.map(b => r.body.head.vars.map(v => termText(b[v]))) });
/** The phases an answer names, besides the star path's own and the schema checks (computed once, then read from their cache). */
const phaseNames = (r) => [...phasesOf(r).keys()].filter(p => p !== 'star' && p !== 'schema').sort();
const sortedRows = (r) => rowsOf(r).map(String).sort();

async function shadowDifferences() {
  const { sparqlShadowDifferences } = await import('../../server/dist/metrics/sparql-shadow-metrics.js');
  return (await sparqlShadowDifferences.get()).values.reduce((n, v) => n + v.value, 0);
}

describe('the star path answers as the existing engine does', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-path-same', S);
    facts = await bsbmFacts(sp, S);
  });
  after(async () => { await sp?.d.close(); });

  it('off, the default, never calls the star path', async () => {
    setStarPath(sp.d, undefined);
    const text = bsbmTemplates(sp.iri).Q1.text(bsbmDraw(seeded(1), facts, sp.iri.types));
    const r = await answered(sp.d, sp.readKey, S, text);
    setStarPath(sp.d, 'off');
    const off = await answered(sp.d, sp.readKey, S, text);
    const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
    assert.equal(answeredByStar(r) || answeredByStar(off), false, 'off answers from the existing engine');
    assert.equal(heldStarSnapshot(S), undefined, 'off loads no snapshot');
    assert.equal(starSnapshotLoading(S), undefined, 'and starts no load');
  });

  it('shadow answers from the existing engine and counts a planted difference', async () => {
    setStarPath(sp.d, 'shadow');
    await untilSnapshotCurrent(sp.d, S, ask);
    const before = await shadowDifferences();
    const same = await answered(sp.d, sp.readKey, S, bsbmTemplates(sp.iri).Q1.text(bsbmDraw(seeded(2), facts, sp.iri.types)));
    assert.equal(answeredByStar(same), false, 'shadow never answers from the star path');
    assert.equal(await shadowDifferences(), before, 'two equal answers count no difference');

    // A statement written into the index without raising its counter: the existing engine reads it, the snapshot does not hold it.
    const terms = sp.d.col(`${S}_rdf_terms`);
    const counter = await terms.findOne({ _id: -1 });
    const o = counter.top + 1;
    await terms.insertOne({ _id: o, k: `L${JSON.stringify(['a planted label', '', ''])}` });
    await terms.updateOne({ _id: -1 }, { $set: { top: o } });
    const idOf = async (key) => (await terms.findOne({ $or: [{ k: key }, { v: key }] }))._id;
    const s = await idOf(`I${sp.at('prod-0')}`);
    const p = await idOf(`I${RDFS_LABEL}`);
    const { packStatement } = await import('../../server/dist/rdf/triple-index/store.js');
    const _id = new Binary(packStatement(s, p, o));
    await sp.d.col(`${S}_rdf_quads`).insertOne({ _id, s, p, o, nK: 1, nF: 0 });
    try {
      const planted = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "a planted label" }`);
      assert.equal(answeredByStar(planted), false, 'shadow answers from the existing engine');
      assert.deepEqual(rowsOf(planted), [[`uri:${sp.at('prod-0')}`]], 'the existing engine\'s answer holds the planted statement');
      assert.equal(await shadowDifferences(), before + 1, 'the difference is counted once');
    } finally {
      await sp.d.col(`${S}_rdf_quads`).deleteOne({ _id });
    }
  });

  it('on answers a query the router refuses, and one with no snapshot held, from the existing engine with the rows off answers', async () => {
    // No star variable and a variable predicate: the router refuses it.
    const twoStars = `SELECT ?p ?o WHERE { <${sp.at('prod-0')}> ?p ?o }`;
    const star = bsbmTemplates(sp.iri)['Q8 without langMatches'].text(bsbmDraw(seeded(3), facts, sp.iri.types));
    setStarPath(sp.d, 'off');
    const offTwo = await answered(sp.d, sp.readKey, S, twoStars);
    const offStar = await answered(sp.d, sp.readKey, S, star);
    setStarPath(sp.d, 'on');
    await untilSnapshotCurrent(sp.d, S, ask);
    const onTwo = await answered(sp.d, sp.readKey, S, twoStars);
    assert.equal(answeredByStar(onTwo), false, 'a refused query is answered by the existing engine');
    assert.deepEqual(sortedRows(onTwo), sortedRows(offTwo), 'with the rows off answers');

    const { heldStarSnapshot } = await starEngine();
    const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
    tripleIndexReplaced(S);
    assert.equal(heldStarSnapshot(S), undefined, 'no snapshot is held');
    const onStar = await answered(sp.d, sp.readKey, S, star);
    assert.equal(answeredByStar(onStar), false, 'with no snapshot the existing engine answers');
    assert.deepEqual(sortedRows(onStar), sortedRows(offStar), 'with the rows off answers');
  });

  for (const name of BSBM_STAR_QUERIES) {
    it(`${name}: ${DRAWS} draws answer on the star path in the shape off answers`, async () => {
      const t = bsbmTemplates(sp.iri)[name];
      // The evaluator spec's seeds (S4): Q4's OFFSET 5 leaves rows to a fifth of these draws.
      const rnd = seeded(name.length * 7919 + name.charCodeAt(1));
      const texts = Array.from({ length: DRAWS }, () => t.text(bsbmDraw(rnd, facts, sp.iri.types)));
      const formats = ['text/csv', 'text/tab-separated-values'];
      setStarPath(sp.d, 'on');
      await untilSnapshotCurrent(sp.d, S, ask);
      const on = [];
      for (const text of texts) {
        const r = await answered(sp.d, sp.readKey, S, text);
        assert.ok(answeredByStar(r), `${name}: the star path answers: ${r.headers['server-timing']}`);
        on.push(r);
      }
      const onFormats = [];
      for (const accept of formats) onFormats.push(await sp.d.sparqlPost(sp.readKey, S, texts[0], { headers: { Accept: accept } }));
      setStarPath(sp.d, 'off');
      let nonEmpty = 0;
      for (let i = 0; i < DRAWS; i++) {
        const off = await answered(sp.d, sp.readKey, S, texts[i]);
        const whole = await answered(sp.d, sp.readKey, S, unsliced(texts[i]));
        assert.equal(on[i].headers['content-type'], off.headers['content-type'], `${name} draw ${i}: the Content-Type`);
        assert.deepEqual(phaseNames(on[i]), phaseNames(off), `${name} draw ${i}: the phases besides star`);
        sameAnswer(asRows(on[i]), asRows(off), `${name} draw ${i}`, { key: t.key, offset: t.offset, limit: t.limit }, asRows(whole));
        if (off.body.results.bindings.length > 0) nonEmpty++;
      }
      assert.ok(nonEmpty >= DRAWS / 5, `${name}: at least a fifth of the draws have rows (${nonEmpty})`);
      for (const [k, accept] of formats.entries()) {
        const off = await sp.d.sparqlPost(sp.readKey, S, texts[0], { headers: { Accept: accept } });
        assert.equal(onFormats[k].status, off.status, `${name} ${accept}: the status`);
        assert.equal(onFormats[k].headers['content-type'], off.headers['content-type'], `${name} ${accept}: the Content-Type`);
        const lines = (x) => x.text.split(/\r?\n/);
        assert.equal(lines(onFormats[k])[0], lines(off)[0], `${name} ${accept}: the header line`);
        assert.equal(lines(onFormats[k]).length, lines(off).length, `${name} ${accept}: the line count`);
      }
    });
  }

  it('a row cap, the index read cap and the deadline refuse on the star path as off refuses', async () => {
    const typed = await sp.d.col(`${S}_rdf_terms`).findOne({ $or: [{ k: `I${RDF_TYPE}` }, { v: `I${RDF_TYPE}` }] });
    assert.ok(await sp.d.col(`${S}_rdf_quads`).countDocuments({ p: typed._id }) > 1_000, 'the space states rdf:type more than a thousand times');
    const crossed = `SELECT ?p WHERE { ?p <${sp.iri.feature}> ?f1 . ?p <${sp.iri.feature}> ?f2 . ?p <${sp.iri.feature}> ?f3 . `
      + `?p <${sp.iri.feature}> ?f4 . ?p <${sp.iri.feature}> ?f5 . ?p <${sp.iri.feature}> ?f6 . FILTER (CONTAINS(STR(?f6), "no such text")) }`;
    const cases = [
      { label: 'the row cap', text: `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l }`, opts: { params: { limit: 3 } }, sparql: {}, status: 413, code: 'sparql_too_many_results' },
      { label: 'the index read cap', text: `SELECT ?s ?t WHERE { ?s <${RDF_TYPE}> ?t }`, opts: {}, sparql: { maxIndexRowsRead: 1_000 }, status: 413, code: 'sparql_too_much_read' },
      { label: 'the deadline', text: crossed, opts: {}, sparql: { timeoutMs: 1_000, maxIndexRowsRead: 200_000_000 }, status: 503, code: 'sparql_timeout' },
    ];
    for (const c of cases) {
      const undo = Object.fromEntries(Object.keys(c.sparql).map(k => [k, undefined]));
      try {
        setStarPath(sp.d, 'on');
        await untilSnapshotCurrent(sp.d, S, ask);
        setSparql(sp.d, c.sparql);
        const on = await sp.d.sparqlPost(sp.readKey, S, c.text, c.opts);
        assert.ok(answeredByStar(on), `${c.label}: the star path took the query: ${on.status} ${on.headers['server-timing']}`);
        setStarPath(sp.d, 'off');
        const off = await sp.d.sparqlPost(sp.readKey, S, c.text, c.opts);
        assert.equal(off.status, c.status, `${c.label}: off refuses ${c.status}: ${off.text.slice(0, 300)}`);
        assert.equal(off.body?.code, c.code, `${c.label}: off refuses ${c.code}`);
        assert.equal(on.status, off.status, `${c.label}: the status`);
        assert.deepEqual(on.body, off.body, `${c.label}: the refusal's body`);
        assert.equal(on.headers['retry-after'], off.headers['retry-after'], `${c.label}: Retry-After`);
      } finally {
        setSparql(sp.d, undo);
      }
    }
  });
});
