/**
 * The star path's door specs compare an answer of the existing engine only when that engine read the index (Q-961, S13d).
 *
 * ## The rule
 *
 * `differential` (`_star-door.mjs`) asks every query with the star path on, then off, and compares. The S13d files write into the index
 * alone (`applyRecords`: no record write stands behind them), so an answer the existing engine reads from the records holds the state
 * before those writes. The engine reads the records when the index cannot serve a query (a verdict of `lagging` once the one second of
 * certification wait has passed on a loaded host). `readFromIndex` (`_star-path.mjs`) asks again while a request raised
 * `ythril_rdf_index_reads_total{source="records"}`, and fails naming the asks when none is ever read from the index.
 *
 * ## Seen red
 *
 * Full run 48971537772 at a76417e70, database shards 1 and 4: `Q1 draw 39: the number of rows 2 !== 1` and `Q1 draw 153: the order key at each
 * position` (`L:Tix` against `L:ember basil`), after the S13d writes, in the two fold files alone. The star path's answers held the
 * rewritten products and the existing engine's held the products of the records. On a76417e70 the first case fails at
 * `the star helpers ask the existing engine until it read the index (readFromIndex)` (no such helper).
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/the-star-door-compares-only-answers-the-existing-engine-read-from-the-index.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as starPath from './_star-path.mjs';

const readFromIndex = (...args) => starPath.readFromIndex(...args);
const recordsReads = () => starPath.recordsReads();

const door = readFileSync(new URL('./_star-door.mjs', import.meta.url), 'utf8');

describe('the star door compares only answers the existing engine read from the index', () => {
  it('a request that read the records is asked again, and its answer is never handed back', async () => {
    assert.equal(typeof starPath.readFromIndex, 'function', 'the star helpers ask the existing engine until it read the index (readFromIndex)');
    const { rdfIndexReadsTotal } = await import('../../server/dist/metrics/rdf-index-metrics.js');
    const before = await recordsReads();
    let asks = 0;
    const { answer, retries } = await readFromIndex(async () => {
      asks++;
      if (asks <= 2) { rdfIndexReadsTotal.inc({ source: 'records' }); return `answer ${asks} from the records`; }
      rdfIndexReadsTotal.inc({ source: 'index' });
      return `answer ${asks} from the index`;
    });
    assert.equal(answer, 'answer 3 from the index');
    assert.equal(retries, 2);
    assert.equal(await recordsReads(), before + 2, 'the counter holds the two reads of the records');
  });

  it('a request answered from the records for the whole wait fails, naming the asks', async () => {
    const { rdfIndexReadsTotal } = await import('../../server/dist/metrics/rdf-index-metrics.js');
    await assert.rejects(readFromIndex(async () => { rdfIndexReadsTotal.inc({ source: 'records' }); return 'never from the index'; }, 400),
      (e) => /read the records, not the index, in each of \d+ asks over 400 ms/.test(e.message));
  });

  it('a request that read the index is answered at once, asked once', async () => {
    let asks = 0;
    const { answer, retries } = await readFromIndex(async () => { asks++; return 'from the index'; });
    assert.deepEqual([answer, retries, asks], ['from the index', 0, 1]);
  });

  it('differential asks its existing-engine requests through readFromIndex, and through nothing else', () => {
    const body = door.slice(door.indexOf('export async function differential'), door.indexOf('/** The statements of the space as RDF/JS quads'));
    assert.ok(body.includes('readFromIndex('), 'differential reads the existing engine\'s answers through readFromIndex');
    const off = body.slice(body.indexOf("setStarPath(sp.d, 'off')"), body.indexOf('let refused = 0'));
    assert.equal(/sparqlPost\(/.test(off.replace(/readFromIndex\(\(\) => sp\.d\.sparqlPost\(/, '')), false, 'no request of the off phase is asked outside readFromIndex');
  });
});
