/**
 * The star path's door specs compare an answer of the existing engine only when that engine read the index, and only over the index the
 * star path answered from (Q-961, S13d; fix r14).
 *
 * ## The rule
 *
 * `differential` (`_star-door.mjs`) asks every query with the star path on, then off, and compares. The S13 files write into the index
 * alone (`applyRecords`: no record write stands behind them), so an answer the existing engine reads from the records holds the state
 * before those writes. The engine reads the records when the index cannot serve a query (a verdict of `lagging` once the one second of
 * certification wait has passed on a loaded host). `readFromIndex` (`_star-path.mjs`) asks each off request once with the space's reads
 * pinned to its index (`pinIndexReads`, `triple-index/read.ts`) and fails at once when the request read the records all the same: the pin
 * decides the source, not the host's load. Between the two phases, the comparison fails on an apply that changed a statement or a term, a
 * swap or a stale mark; never on the write counter alone, which the follower's catch-up runs raise with no change.
 *
 * ## Seen red
 *
 * Full run 48971537772 at a76417e70, database shards 1 and 4: `Q1 draw 39: the number of rows 2 !== 1` and `Q1 draw 153: the order key at each
 * position` (`L:Tix` against `L:ember basil`), after the S13d writes. Full run 48982774239 at 68d4a458c: r13's retry until the verdict said
 * `index` never got one in 7 asks over 60 s (shards 1 and 4), and its check of the write counter failed on 7 to 10 with no write of the spec
 * (shards 0, 3 and 6). On 68d4a458c the first case fails at `the engine pins a space's reads to its index for the specs (pinIndexReads)`.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/the-star-door-compares-only-answers-the-existing-engine-read-from-the-index.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as starPath from './_star-path.mjs';

const door = readFileSync(new URL('./_star-door.mjs', import.meta.url), 'utf8');
const differentialBody = door.slice(door.indexOf('export async function differential'), door.indexOf('/** The statements of the space as RDF/JS quads'));

describe('the star door compares only answers the existing engine read from the index', () => {
  it('a request is asked once with its space pinned to the index, and answered', async () => {
    const read = await import('../../server/dist/rdf/triple-index/read.js');
    assert.equal(typeof read.pinIndexReads, 'function', 'the engine pins a space\'s reads to its index for the specs (pinIndexReads)');
    let asks = 0;
    const answer = await starPath.readFromIndex('q961-pin', async () => { asks++; return 'from the index'; });
    assert.deepEqual([answer, asks], ['from the index', 1]);
  });

  it('a request that read the records under the pin fails at once, asked once, naming the space', async () => {
    const { rdfIndexReadsTotal } = await import('../../server/dist/metrics/rdf-index-metrics.js');
    let asks = 0;
    await assert.rejects(starPath.readFromIndex('q961-pin', async () => { asks++; rdfIndexReadsTotal.inc({ source: 'records' }); return 'from the records'; }),
      (e) => /the existing engine read the records of q961-pin under the pin \(1 read\(s\)\)/.test(e.message));
    assert.equal(asks, 1, 'the request is not asked again until the host is quiet');
  });

  it('differential asks its existing-engine requests through readFromIndex, and through nothing else', () => {
    assert.ok(differentialBody.includes('readFromIndex(S, '), 'differential reads the existing engine\'s answers through readFromIndex, pinned to its space');
    const off = differentialBody.slice(differentialBody.indexOf("setStarPath(sp.d, 'off')"), differentialBody.indexOf('let refused = 0'));
    assert.equal(/sparqlPost\(/.test(off), false, 'no request of the off phase is asked outside readFromIndex');
  });

  it('differential fails on an apply that changed the index between its phases, not on the write counter alone', () => {
    assert.ok(differentialBody.includes('onTripleIndexApplied('), 'differential listens for the applies between its phases');
    assert.match(differentialBody, /a\.quads\.length > 0 \|\| a\.terms\.length > 0/, 'an apply counts when it changed a quad row or a term');
    assert.equal(/writes: row\?\.writes/.test(differentialBody), false, 'the write counter is no sign of a changed index: the follower raises it with no change');
  });
});
