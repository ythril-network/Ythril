/**
 * A SELECT the star path answers is metered and written from term ids, and every body and refusal is the one the door wrote from terms
 * (Q-961, slice S11b1; `server/src/rdf/star/answer-bytes.ts`, `server/src/rdf/sparql-answer.ts`).
 *
 * ## The rules
 *
 * 1. **Bodies byte-equal.** For SPARQL results JSON, CSV and TSV, the body the star path writes from the ids of its rows is the body the
 *    existing engine's rows are written to by the door's writers: byte for byte for an ordered answer, and for an unordered one the same
 *    header and the same rows (lines, or JSON bindings as `JSON.stringify` writes them) in any order. The terms: a plain, a typed and a
 *    tagged literal, a tag with a region, a quote, a backslash, control characters, non-ASCII text, a lone surrogate, a custom datatype, an
 *    IRI every TSV escape meets, and an unbound cell (OPTIONAL). A blank node is left out: no stored key names one (`termKey` writes none),
 *    so the star path binds none. The door counts each answer it metered and each body it wrote from ids (`sparqlStarIdCounts`). Since
 *    S11b3 the id writer builds the body as bytes the door sends as they are, and the door counts each such body (`bytes`), so an edit
 *    back to a string body fails here; the terms add the cells the byte writer copies or escapes: characters of two, three and four UTF-8
 *    bytes and U+2028 in plain and typed literals, an IRI with a quote, a backslash and a tab, an IRI with a comma, a value with a comma,
 *    a quote and a line break, and a tag n3 rewrites (`en-GB`), whose term is decoded.
 * 2. **The byte meter on ids.** With `sparql.maxResultBytes` at the exact bytes of an answer over plain, typed, tagged and twin literals
 *    (counted from its bindings, and checked against `termBytes` over the evaluator's decoded terms) the star path answers it; one byte
 *    less is `413 sparql_answer_too_large`, as the existing engine refuses it. Since S11b3 the answer holds escaped, multi-byte and
 *    decoded cells.
 * 3. **The row bound on ids.** At a bound of the answer's size it is answered whole; at one less it is `413 sparql_too_many_results` with
 *    no row, with and without DISTINCT, as the existing engine refuses it.
 *
 * ## Seen red
 *
 * On 3f408cc27 (terms decoded per cell, then JSON term objects): every case fails at its first line, `the door counts the answers it
 * metered and wrote from term ids (sparqlStarIdCounts)`: the counter does not exist. The S11b3 lines on 9f6ff3e48 (bodies written as
 * strings): the bodies case fails at `odd terms, ordered, json: the door sent the bytes the id writer built, no string`, the meter case at
 * `at 1202201 bytes: the body was sent as the id writer's bytes` (its `termBytes` line, over the new terms, passes before it).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-answer-is-written-from-term-ids-byte-equal-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, plantOddTerms, ODD_TERMS, ODD_NOTE, LINE_SEPARATOR, bindingBytes, snapshotOf, planOf, evaluatorModule } from './_star-evaluator.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-id-answer';
const TYPES = { json: 'application/sparql-results+json', csv: 'text/csv', tsv: 'text/tab-separated-values' };
let sp;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${ODD_NOTE}> "nobody at all" }`);
/** The door's id counters, which the change adds. */
async function idCounts() {
  const { sparqlStarIdCounts } = await import('../../server/dist/rdf/sparql-answer.js');
  assert.equal(typeof sparqlStarIdCounts, 'function', 'the door counts the answers it metered and wrote from term ids (sparqlStarIdCounts)');
  return sparqlStarIdCounts();
}

/**
 * `text` asked as `type` with the star path in `mode`; under `on` the star path must answer it. The response carries `ids`: how many
 * answers this request alone had metered and written from term ids (the wait for a current snapshot asks queries of its own first).
 */
async function asked(mode, text, type, opts = {}) {
  setStarPath(sp.d, mode);
  if (mode === 'on') await untilSnapshotCurrent(sp.d, S, ask);
  const before = await idCounts();
  const r = await sp.d.sparqlPost(sp.readKey, S, text, { ...opts, headers: { Accept: TYPES[type] } });
  const after = await idCounts();
  if (mode === 'on') assert.ok(answeredByStar(r), `${type}: the star path answers (${r.status}): ${r.headers['server-timing']}\n${text}`);
  r.ids = { metered: after.metered - before.metered, written: after.written - before.written, bytes: after.bytes - before.bytes };
  return r;
}

/** The rows of a body as text, in any order, beside its header: JSON bindings as `JSON.stringify` writes each, CSV and TSV lines. */
function rowsOfBody(type, body) {
  if (type === 'json') {
    const parsed = JSON.parse(body);
    return { head: JSON.stringify(parsed.head), rows: parsed.results.bindings.map(b => JSON.stringify(b)).sort() };
  }
  const end = type === 'csv' ? '\r\n' : '\n';
  assert.ok(body.endsWith(end), `${type}: the body ends with its line end`);
  const [head, ...rows] = body.slice(0, -end.length).split(end);
  return { head, rows: rows.sort() };
}

/** Ask `text` with the star path on and off in every result type, and compare the bodies (whole when `ordered`); answers the JSON of `on`. */
async function sameBodies(label, text, ordered) {
  let json = null;
  for (const type of Object.keys(TYPES)) {
    const on = await asked('on', text, type);
    assert.equal(on.ids.written, 1, `${label}, ${type}: the body was written from term ids`);
    assert.equal(on.ids.bytes, 1, `${label}, ${type}: the door sent the bytes the id writer built, no string (sparqlStarIdCounts().bytes)`);
    const off = await asked('off', text, type);
    assert.equal(on.status, 200, `${label}, ${type}: answered (${on.status}) ${on.text.slice(0, 300)}`);
    assert.equal(off.status, 200, `${label}, ${type}: off answered (${off.status})`);
    assert.equal(on.headers['content-type'], off.headers['content-type'], `${label}, ${type}: the Content-Type`);
    if (type === 'json') {
      assert.equal(on.text, JSON.stringify(JSON.parse(on.text)), `${label}: the JSON body is what JSON.stringify writes for its content`);
      json = JSON.parse(on.text);
    }
    if (ordered) assert.equal(on.text, off.text, `${label}, ${type}: the bodies byte for byte`);
    else assert.deepEqual(rowsOfBody(type, on.text), rowsOfBody(type, off.text), `${label}, ${type}: the header and the rows`);
  }
  return json;
}

describe('the star answer is written from term ids, byte-equal', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-id-answer', S);
    // Planted before any snapshot loads, so the snapshot holds them as the existing engine reads them.
    await plantOddTerms(sp, ODD_TERMS);
  });
  after(async () => { await sp?.d.close(); });

  it('JSON, CSV and TSV bodies are the ones the door writes from terms: odd literals, an odd IRI, an unbound cell', async () => {
    const i = sp.iri;
    const json = await sameBodies('odd terms, ordered', `SELECT ?s ?v WHERE { ?s <${ODD_NOTE}> ?v } ORDER BY ?s ?v`, true);
    const values = json.results.bindings.map(b => b.v);
    assert.equal(values.length, ODD_TERMS.length, 'every odd term answered');
    for (const [what, test] of [['a typed literal', v => v.datatype === 'http://www.w3.org/2001/XMLSchema#integer'], ['a tagged literal', v => v['xml:lang'] === 'en'],
      ['a tag with a region', v => v['xml:lang'] === 'en-gb'], ['a quote and a backslash', v => v.value.includes('"') && v.value.includes('\\')],
      ['a control character', v => v.value.includes('\u0000')], ['non-ASCII text', v => v.value.includes('日本')], ['an IRI', v => v.type === 'uri'],
      ['a custom datatype', v => v.datatype === 'http://example.org/dt#custom'], ['U+2028 beside four-byte text', v => v.value.includes(`😀${LINE_SEPARATOR}`)],
      ['an IRI JSON escapes', v => v.type === 'uri' && v.value.includes('"') && v.value.includes('\\') && v.value.includes('\t')],
      ['an IRI CSV quotes, in non-ASCII text', v => v.type === 'uri' && v.value.includes('é,日😀')],
      ['a value with a comma, a quote and a line break', v => v.value === 'one, "two"\r\nthree'],
      ['a tag n3 rewrites, so a decoded term', v => v['xml:lang'] === 'en-gb' && v.value === 'an upper region']]) {
      assert.ok(values.some(test), `the answer holds ${what}`);
    }
    const optional = await sameBodies('an OPTIONAL with unbound cells',
      `SELECT ?s ?t ?v WHERE { ?s <${i.productType}> ?t . OPTIONAL { ?s <${ODD_NOTE}> ?v } }`, false);
    assert.ok(optional.results.bindings.some(b => b.v === undefined) && optional.results.bindings.some(b => b.v !== undefined), 'the answer has bound and unbound cells');
  });

  it('the byte meter counts the ids exactly: at the bytes of the answer it answers, one byte less is sparql_answer_too_large', async () => {
    const text = `SELECT ?s ?v WHERE { ?s <${ODD_NOTE}> ?v }`;
    const off = await asked('off', text, 'json');
    const bytes = bindingBytes(off.body);
    // The same count over the terms the evaluator decodes, by the door's own measure.
    const { termBytes } = await import('../../server/dist/rdf/answer-size.js');
    const { evaluateStar } = await evaluatorModule();
    const decoded = await evaluateStar(await planOf(text), await snapshotOf(S), { files: false, cap: 1_000_000, deadline: Date.now() + 60_000 });
    assert.equal(decoded.rows.flat().filter(t => t !== undefined).reduce((n, t) => n + termBytes(t), 0), bytes, 'termBytes over the decoded terms');
    try {
      for (const [max, status] of [[bytes, 200], [bytes - 1, 413]]) {
        setSparql(sp.d, { maxResultBytes: max });
        const on = await asked('on', text, 'json');
        assert.equal(on.ids.metered, 1, `at ${max} bytes: the answer was metered on term ids`);
        assert.equal(on.ids.bytes, status === 200 ? 1 : 0, `at ${max} bytes: ${status === 200 ? 'the body was sent as the id writer\'s bytes' : 'no body was written'}`);
        const offAt = await asked('off', text, 'json');
        assert.equal(on.status, status, `at ${max} of ${bytes} bytes: ${on.status} ${on.text.slice(0, 300)}`);
        assert.equal(offAt.status, status, `at ${max} of ${bytes} bytes, off: ${offAt.status}`);
        if (status === 413) {
          assert.equal(on.body.code, 'sparql_answer_too_large', 'the code');
          assert.deepEqual(on.body, offAt.body, 'the refusal\'s body');
        } else {
          assert.equal(on.body.results.bindings.length, ODD_TERMS.length, 'every row');
        }
      }
    } finally {
      setSparql(sp.d, { maxResultBytes: undefined });
    }
  });

  for (const distinct of [false, true]) {
    it(`the row bound on ids${distinct ? ', DISTINCT' : ''}: at the answer's size it answers whole, at one less it refuses with no row`, async () => {
      const text = `SELECT ${distinct ? 'DISTINCT ' : ''}?v WHERE { ?s <${ODD_NOTE}> ?v }`;
      const size = (await asked('off', text, 'json')).body.results.bindings.length;
      // The twins are one term: DISTINCT holds fewer rows than the statements.
      assert.equal(size, distinct ? ODD_TERMS.length - 1 : ODD_TERMS.length, 'the answer\'s size');
      for (const bound of [size, size - 1]) {
        const on = await asked('on', text, 'json', { params: { limit: bound } });
        assert.equal(on.ids.metered, 1, `at bound ${bound}: the answer was metered on term ids`);
        const off = await asked('off', text, 'json', { params: { limit: bound } });
        if (bound === size) {
          assert.equal(on.status, 200, `at bound ${bound}: answered (${on.status}) ${on.text.slice(0, 300)}`);
          assert.equal(on.body.results.bindings.length, size, 'every row');
        } else {
          assert.equal(on.status, 413, `at bound ${bound}: refused (${on.status})`);
          assert.equal(on.body.code, 'sparql_too_many_results', 'the code');
          assert.equal(on.body.results, undefined, 'no row of it answered');
          assert.deepEqual(on.body, off.body, 'the refusal\'s body');
        }
      }
    });
  }
});
