/**
 * The browser bench reads the marks the Graph tab writes (bundle-442, Q-1087).
 *
 * ## What it prevents
 *
 * testing/graph-cloud-bench.mjs times the first picture and the settled layout from two W3C User Timing marks the tab writes
 * (client/src/app/pages/graph/graph-cloud-marks.ts, `GRAPH_CLOUD_MARKS`). The bench is plain JavaScript run against a browser, so it cannot
 * import the TypeScript constant and repeats the names. A mark renamed on one side only would leave the bench waiting for a mark that never
 * comes, and its timeout reads as a slow machine. This reads both files and holds every name the tab writes equal to one the bench reads.
 *
 * Run: node --test testing/standalone/the-graph-cloud-bench-reads-the-marks-the-tab-writes.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const MARKS_TS = 'client/src/app/pages/graph/graph-cloud-marks.ts';
const BENCH = 'testing/graph-cloud-bench.mjs';

/** The mark names a source spells: every quoted `graph-cloud:<word>` string. */
const markNames = (text) => [...new Set([...text.matchAll(/['"`](graph-cloud:[a-z-]+)['"`]/g)].map((m) => m[1]))].sort();

describe('the graph cloud bench reads the marks the tab writes', () => {
  it('the name reader finds quoted mark names and nothing else', () => {
    assert.deepEqual(markNames(`const A = 'graph-cloud:first-picture'; // graph-cloud:loose\nconst B = "graph-cloud:layout-settled";`),
      ['graph-cloud:first-picture', 'graph-cloud:layout-settled']);
  });

  it('every mark the tab writes is a mark the bench reads, and the bench reads no other', () => {
    const tab = markNames(readFileSync(MARKS_TS, 'utf8'));
    assert.ok(tab.length >= 2, `${MARKS_TS} names ${tab.length} marks; the bench needs the first picture and the settled layout`);
    assert.deepEqual(markNames(readFileSync(BENCH, 'utf8')), tab, `${BENCH} and ${MARKS_TS} spell the marks differently`);
  });
});
