/**
 * A test reads the live heap through `liveHeap` (`testing/_shared/live-heap.mjs`), never by itself.
 *
 * ## The rule
 *
 * No tracked `.js`, `.mjs` or `.cjs` under `testing/` asks the runtime how much of the heap is in use, in any of its spellings ({@link READING}),
 * outside the helper. A caller imports `liveHeap`.
 *
 * ## What it prevents
 *
 * The plain figure counts the code V8 compiles, at a moment of its own, beside the data the test means. A test that takes one such reading and holds
 * it to a bound close by is red on a busy machine although nothing it measures has changed. The helper leaves compiled code out.
 *
 * ## What it leaves alone
 *
 * A file that keeps the highest of many readings and holds it to a bound far above asks another question. It stands in {@link OWN_READING} with its
 * reason, and an entry whose file no longer reads the heap by itself is refused, so the list cannot outlive its reasons. The heap's limit
 * (`heap_size_limit`) and the process's resident memory (`rss`) are not readings of live data and stay free.
 *
 * ## It cannot pass by reading nothing
 *
 * The files come from `trackedSources`, which throws below its floor, comments are blanked, and the matcher is shown to be red on a planted copy of
 * each spelling.
 *
 * Run: node --test testing/standalone/a-test-reads-the-live-heap-through-one-helper.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import v8 from 'node:v8';
import { liveHeap } from '../_shared/live-heap.mjs';
import { REPO_ROOT, trackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const HELPER = 'testing/_shared/live-heap.mjs';
/** This file holds the spellings it refuses, as text it plants. */
const THIS_FILE = 'testing/standalone/a-test-reads-the-live-heap-through-one-helper.test.js';
const FLOOR = 500;

/** The files that read the heap by themselves, each with the reason. */
const OWN_READING = {
  'testing/standalone/the-import-sort-holds-its-memory.test.js': 'the highest of many readings during a sort, held to a ceiling several times above it',
  'testing/standalone/the-rdf-import-parser-streams-a-graph-array-in-bounded-memory.test.js': 'the highest of many readings during a parse, held to a ceiling that lies between two readers far apart',
  'testing/standalone/_import-memory-fill.mjs': 'the highest of many readings against the limit of the whole heap, where compiled code takes room as well',
};

/** Each way the runtime tells the heap in use: the process's own figure, V8's figure, and V8's figure per space. */
const READING = /\b(?:heapUsed|used_heap_size|getHeapSpaceStatistics)\b/;

/** The 1-based lines of `source` that read the heap in use, comments left out. */
function readingLines(source) {
  return blankComments(source).split('\n').flatMap((line, i) => (READING.test(line) ? [i + 1] : []));
}

const linesOf = (file) => readingLines(readFileSync(join(REPO_ROOT, file), 'utf8'));

describe('the matcher this rule stands on (each refuses a planted copy, in memory)', () => {
  it('refuses each spelling of a reading, also taken apart', () => {
    for (const planted of [
      'const before = process.memoryUsage().heapUsed;',
      'const { heapUsed } = process.memoryUsage();',
      'const now = v8.getHeapStatistics().used_heap_size;',
      'const spaces = v8.getHeapSpaceStatistics();',
    ]) assert.deepEqual(readingLines(`\n${planted}\n`), [2], planted);
  });

  it('leaves a comment, the limit of the heap and the resident memory alone', () => {
    assert.deepEqual(readingLines('// process.memoryUsage().heapUsed\n/* used_heap_size */'), []);
    assert.deepEqual(readingLines('const limit = v8.getHeapStatistics().heap_size_limit;\nconst rss = process.memoryUsage().rss;'), []);
  });
});

describe('the tests read the live heap through one helper', () => {
  const files = () => trackedSources('testing', { ext: ['.js', '.mjs', '.cjs'], floor: FLOOR, exclude: [HELPER, THIS_FILE] });

  it('no other tracked test, fixture or script under testing/ reads it by itself (import liveHeap)', () => {
    const sites = files().filter((file) => !Object.hasOwn(OWN_READING, file)).flatMap((file) => linesOf(file).map((line) => `${file}:${line}`));
    assert.deepEqual(sites, [], `the heap is read by hand here: import liveHeap from ${HELPER}, which leaves compiled code out`);
  });

  it('every file on the list is there, still reads the heap by itself, and says why', () => {
    const all = new Set(files());
    for (const [file, reason] of Object.entries(OWN_READING)) {
      assert.ok(all.has(file), `${file} is not tracked: take it off the list`);
      assert.ok(linesOf(file).length > 0, `${file} no longer reads the heap by itself: take it off the list`);
      assert.ok(reason.length > 20, `${file} gives no reason`);
    }
  });

  it('the helper leaves out what every space for compiled code holds', () => {
    const live = liveHeap();
    const spaces = v8.getHeapSpaceStatistics();
    const used = (list) => list.reduce((sum, space) => sum + space.space_used_size, 0);
    // By the beginning of the name, so a space V8 adds beside the ones the helper names turns this red.
    const compiled = used(spaces.filter((space) => /^(?:code|trusted)_/.test(space.space_name)));
    assert.ok(compiled > 0, 'no space holds compiled code: V8 names them otherwise now, so the helper leaves nothing out');
    assert.ok(used(spaces) - live >= compiled, `the helper reads ${live} of ${used(spaces)} bytes, and compiled code takes ${compiled} of them`);
  });
});
