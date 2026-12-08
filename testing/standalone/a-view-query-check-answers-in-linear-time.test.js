/**
 * A view's `sparql` that the parser refuses is told apart from an Update in time linear in its text, whatever the text holds (Q-1016,
 * security audit ythril-run-2 finding rdf/view-construct/update-detect-regex-redos).
 *
 * The defect it prevents: the check that tells an Update from a broken query ran a nested lazy pattern over the PREFIX and BASE
 * declarations on the main thread. Repeated `PREFIX ` tokens made it backtrack exponentially (360 ms at 24 tokens, about x1.9 per
 * token), so a few hundred bytes from any token able to save a view stalled every request and every sync. Its answers stay as they
 * were: an Update after any prologue is `sparqlNotConstruct`, a broken text is `sparqlInvalid`.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { withinBound } from '../_shared/within-bound.mjs';

const { checkViewSparql, firstKeywordAfterPrologue } = await import('../../server/dist/rdf/view-construct.js');

/** The most a refused text of at most 16 KiB may take to be judged; the backtracking pattern took over a second at 26 tokens. */
const BOUND_MS = 50;

async function timed(query) {
  const start = performance.now();
  const answer = await checkViewSparql({ query });
  return { answer, ms: performance.now() - start };
}

describe('a view query the parser refuses is judged in time linear in its text', () => {
  // The parser builds itself on its first call (about 0.4 s in the runner), whatever the text: one call with an unrelated text first,
  // so the bound measures what the judged text costs and not the start-up.
  before(async () => { await checkViewSparql({ query: 'SELECT * WHERE {' }); });

  it("40 bare `PREFIX ` tokens are judged a broken text in under 50 ms", async () => {
    const { answer, ms } = await timed('PREFIX '.repeat(40));
    assert.equal(answer.problem, 'sparqlInvalid', JSON.stringify(answer));
    assert.ok(ms < BOUND_MS, `judged in ${ms.toFixed(1)} ms, over ${BOUND_MS} ms`);
  });

  // The parser reads 800 declarations before it refuses this text, which takes tens of milliseconds on a loaded runner and is the
  // parser's own linear cost; the bound here is on the prologue scan this check adds, and the save's answer is asserted apart.
  it('16 KiB of declarations followed by an Update is judged an Update, and the prologue scan takes under 50 ms', async () => {
    const query = `${'PREFIX a: <urn:x:a> '.repeat(800)}INSERT DATA { <urn:x:a> <urn:x:b> <urn:x:c> }`;
    assert.ok(Buffer.byteLength(query, 'utf8') <= 16 * 1024, 'the text fits the 16 KiB bound, so the size refusal does not answer');
    const { answer } = await timed(query);
    assert.equal(answer.problem, 'sparqlNotConstruct', JSON.stringify(answer));
    assert.equal(firstKeywordAfterPrologue(query), 'INSERT');
    // A scan that ran over the bound on a loaded machine runs once more before it is a finding (58.7 ms in one loaded preflight).
    withinBound(() => firstKeywordAfterPrologue(query), BOUND_MS, { label: 'the prologue scan of 16 KiB of declarations' });
  });

  // Each row: a text, and what the save answers it as. The Updates the parser of queries refuses are named as Updates after any prologue,
  // comment or letter case; a broken query and a commented-out Update keyword are broken texts.
  const ROWS = [
    ['INSERT DATA { <urn:x:a> <urn:x:b> <urn:x:c> }', 'sparqlNotConstruct'],
    ['PREFIX ex: <urn:x:> DELETE WHERE { ?s ?p ?o }', 'sparqlNotConstruct'],
    ['BASE <urn:b> PREFIX : <urn:x:>\n# a comment\nload <urn:x:doc>', 'sparqlNotConstruct'],
    ['prefix ex:<urn:x:>WITH <urn:x:g> DELETE { ?s ?p ?o } WHERE { ?s ?p ?o }', 'sparqlNotConstruct'],
    ['CLEAR ALL', 'sparqlNotConstruct'],
    ['CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p', 'sparqlInvalid'],
    ['PREFIX : <urn:x:> CONSTRUCT { ?s ?p', 'sparqlInvalid'],
    ['# INSERT\nCONSTRUCT { ?s ?p', 'sparqlInvalid'],
  ];
  for (const [query, problem] of ROWS) {
    it(`${JSON.stringify(query)} is answered as ${problem}`, async () => {
      const answer = await checkViewSparql({ query });
      assert.equal(answer.problem, problem, JSON.stringify(answer));
    });
  }
});
