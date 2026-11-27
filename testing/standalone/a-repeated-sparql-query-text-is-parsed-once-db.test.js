/**
 * A query text the SPARQL door has parsed is not parsed again while it is held, and a text that differs is never answered from another's
 * parse (Q-961, slice S7; `server/src/rdf/sparql-answer.ts`, the parsed-query cache).
 *
 * ## The rules
 *
 * 1. **A repeated text skips the parse.** The second and third asks of one text run no parser (`sparqlParseCounts().parsed` stays) and
 *    answer the same rows as the first.
 * 2. **A different text never hits.** A text one character apart is parsed, and answers its own rows; so is a text whose only difference is
 *    the protocol's dataset (`default-graph-uri`), which is part of what the parse is held under.
 * 3. **A refused text is refused each time.** A text the parser refuses answers its refusal on every ask.
 *
 * ## Seen red
 *
 * On e9cc78fe3 (no cache): rule 1 fails at its first read of `sparqlParseCounts` (the door exports none: not a function).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-repeated-sparql-query-text-is-parsed-once-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, rowTexts } from './_sparql-doors.mjs';
import { landAll, entityDoc } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q961-parse-once';
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
let d, reader;

const parsed = async () => (await import('../../server/dist/rdf/sparql-answer.js')).sparqlParseCounts().parsed;
const labelOf = (name) => `SELECT ?e WHERE { ?e <${LABEL}> "${name}" }`;

async function rowsOf(text, opts) {
  const r = await d.sparqlPost(reader.key, S, text, opts);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return rowTexts(r.body).join(' | ');
}

describe('a repeated sparql query text is parsed once', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-parse-once', spaces: [{ id: S, meta: rdfMeta(S) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    reader = await d.mint('q961-parse-reader', {}, { admin: true });
    await landAll(d, S, [['entities', entityDoc(S, 'p1', 'Parsed once', 'thing')], ['entities', entityDoc(S, 'p2', 'Parsed twice', 'thing')]]);
  });
  after(async () => { await d?.close(); });

  it('a repeated text skips the parse and answers the same rows', async () => {
    const text = labelOf('Parsed once');
    const at = await parsed();
    const first = await rowsOf(text);
    assert.match(first, /p1/, 'the first ask answers the record');
    assert.equal(await parsed(), at + 1, 'the first ask parses');
    assert.equal(await rowsOf(text), first, 'the second ask answers the same rows');
    assert.equal(await rowsOf(text), first, 'the third ask answers the same rows');
    assert.equal(await parsed(), at + 1, 'the repeated asks parse nothing');
  });

  it('a text one character apart, or with another dataset, is parsed and answers its own rows', async () => {
    await rowsOf(labelOf('Parsed once'));
    const at = await parsed();
    const other = await rowsOf(labelOf('Parsed twice'));
    assert.match(other, /p2/, 'the other text answers its own record');
    assert.doesNotMatch(other, /p1/, 'and not the first text\'s');
    assert.equal(await parsed(), at + 1, 'the other text is parsed');
    const r = await d.sparqlPost(reader.key, S, labelOf('Parsed once'), { params: { 'default-graph-uri': 'urn:q961:no-such-graph' } });
    assert.equal(await parsed(), at + 2, `the same text with a dataset is parsed (answered ${r.status})`);
  });

  it('a refused text is refused on every ask', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await d.sparqlPost(reader.key, S, 'SELECT ?x WHERE { ?x');
      assert.equal(r.status, 400, `ask ${i} of a malformed text: ${r.text.slice(0, 200)}`);
    }
  });
});
