/**
 * A SPARQL request from a caller whose slot is held is refused busy before it is judged, and the slot a request takes is released on every
 * way it ends (Q-961, slice S13i, change 2; `server/src/rdf/sparql-answer.ts` `prepareSparql`).
 *
 * ## The rules
 *
 * 1. **Slot first.** The slot is taken before the parameters, the text and the members are judged: a busy caller is `503 sparql_busy` with
 *    `Retry-After` for a malformed query and a bad `limit` too, on REST and MCP, and nothing of the query is parsed. (Before S13i a busy
 *    caller's query was parsed and its members resolved, 1.5 ms of the loop for each refusal: S13h6 measured half of the loop at 16/5 in
 *    refused requests.) The one change of the answers: a malformed query from a busy caller is 503, no longer 400.
 * 2. **Released on a refusal.** A request refused for its parameters or its text leaves the caller's slot free.
 * 3. **A HEAD holds none.** A HEAD runs nothing: it leaves the caller's slot free.
 *
 * ## Seen red
 *
 * On 7007b6bb2 rule 1 fails at `a malformed query from a busy caller: 400` (judged first). Rules 2 and 3 hold on 7007b6bb2 (no slot is
 * taken before the run there); they fail on the mutations that drop the release from the judge's refusal path (rule 2) and take a slot
 * for a HEAD (rule 3).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-busy-sparql-request-is-refused-before-it-is-judged-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { loadDistModule, needModule } from './_load-dist-module.mjs';
import { openSparqlDoors } from './_sparql-doors.mjs';

const skip = await mongoSkipReason();
const S = 'spq-slot-first';
const STAMP = '2026-03-04T05:06:07.000Z';
const GOOD = 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 3';

let d, tok, slots, answer;
const fmt = (a) => `${a.status} ${(a.text ?? '').slice(0, 300)}`;
/** Whether the caller's slot is free now: taken and given back at once. */
const slotFree = () => { const s = slots.takeSlot('sparql', tok.id); s?.release(); return s !== null; };

describe('a busy SPARQL request is refused before it is judged', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 's13i-slot-first', spaces: [{ id: S }] });
    await d.seed(S, 'entity', Array.from({ length: 3 }, (_, i) => ({ _id: `e-${i}`, name: `N${i}`, type: 'Person', createdAt: STAMP, updatedAt: STAMP })));
    tok = await d.mint('s13i-slot-first', { [S]: d.row({ knowledge: 'read' }) });
    slots = needModule(await loadDistModule('../../server/dist/util/slots.js', import.meta.url), ['takeSlot'], 'the slots');
    answer = needModule(await loadDistModule('../../server/dist/rdf/sparql-answer.js', import.meta.url), ['sparqlParseCounts'], 'the SPARQL act');
  });
  after(async () => { await d?.close(); });

  it('a busy caller is 503 sparql_busy for a malformed query and a bad limit, on REST and MCP, and nothing of it is parsed', async () => {
    const held = slots.takeSlot('sparql', tok.id);
    assert.ok(held, 'the test could not take the caller\'s slot');
    try {
      const parsed = answer.sparqlParseCounts().parsed;
      const malformed = await d.sparqlGet(tok.key, S, `SELECT ?s WHERE { ?s ?p  # s13i ${Date.now()}`);
      assert.equal(malformed.status, 503, `a malformed query from a busy caller: ${fmt(malformed)}`);
      assert.equal(malformed.body?.code, 'sparql_busy');
      assert.equal(malformed.headers['retry-after'], '5', 'Retry-After');
      const limit = await d.sparqlGet(tok.key, S, GOOD, { limit: 'x' });
      assert.equal(limit.status, 503, `a bad limit from a busy caller: ${fmt(limit)}`);
      const fresh = await d.sparqlGet(tok.key, S, `SELECT ?s WHERE { ?s ?p ?o } LIMIT 2 # s13i ${Date.now()}`);
      assert.equal(fresh.status, 503, `a valid query from a busy caller: ${fmt(fresh)}`);
      const m = await d.sparqlMcp(tok.key, { space: S, query: 'SELECT ?s WHERE {' });
      assert.ok(m.isError && m.text.includes('sparql_busy'), `MCP, a malformed query from a busy caller: ${m.text.slice(0, 300)}`);
      assert.equal(answer.sparqlParseCounts().parsed, parsed, 'a busy caller\'s query text was parsed');
    } finally { held.release(); }
  });

  it('a request refused for its parameters or its text leaves the caller\'s slot free', async () => {
    const malformed = await d.sparqlGet(tok.key, S, 'SELECT ?s WHERE {');
    assert.equal(malformed.status, 400, fmt(malformed));
    assert.ok(slotFree(), 'the slot of a request refused for its text is still held');
    const limit = await d.sparqlGet(tok.key, S, GOOD, { limit: 'x' });
    assert.equal(limit.status, 400, fmt(limit));
    assert.ok(slotFree(), 'the slot of a request refused for its limit is still held');
    const m = await d.sparqlMcp(tok.key, { space: S, query: 'SELECT ?s WHERE {' });
    assert.ok(m.isError, `MCP: ${m.text.slice(0, 300)}`);
    assert.ok(slotFree(), 'the slot of an MCP call refused for its text is still held');
    const ok = await d.sparqlGet(tok.key, S, GOOD);
    assert.equal(ok.status, 200, `after the refusals: ${fmt(ok)}`);
    assert.ok(slotFree(), 'the slot of an answered query is still held');
  });

  it('a HEAD leaves the caller\'s slot free', async () => {
    const head = await d.sparqlRest(tok.key, 'HEAD', `/api/brain/spaces/${S}/sparql?query=${encodeURIComponent(GOOD)}`);
    assert.equal(head.status, 200, fmt(head));
    assert.ok(slotFree(), 'a HEAD left the caller\'s slot held');
  });
});
