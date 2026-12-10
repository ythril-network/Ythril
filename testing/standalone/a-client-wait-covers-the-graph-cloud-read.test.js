/**
 * The client waits longer for the graph cloud than the server may take to answer it (bundle-443, pre-ship reliability lens).
 *
 * ## What it prevents
 *
 * A cloud the server answers after the client has given up: the page says the read failed while a good answer is on its way. A `kinds=all`
 * read has its deadline (`READ_MS`, or `GRAPH_CLOUD_ALL_READ_MS` with `all=1`), and a read that deadline stops then counts the lines it did
 * not reach for up to `STOPPED_COUNT_MS` more, so the longest answer is the deadline plus that grace. The client gives up on a default read at
 * `WAIT_GIVE_UP_MS` and on Load all at `ALL_WAIT_MS`; each must stay above its sum. Read from the source text, so the constants are the ones
 * that ship.
 *
 * Run: node --test testing/standalone/a-client-wait-covers-the-graph-cloud-read.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...p) => readFileSync(join(...p), 'utf8');
/** The number a `const NAME = 12_345;` line gives NAME, or a failure naming the file to re-anchor. */
function constant(src, name, file) {
  const m = new RegExp(`const ${name} = ([0-9_]+);`).exec(src);
  assert.ok(m, `${name} is no longer a number literal in ${file}: re-anchor this test`);
  return Number(m[1].replaceAll('_', ''));
}

const serverFile = 'server/src/brain/graph-cloud.ts';
const server = read('server', 'src', 'brain', 'graph-cloud.ts');
const readMs = constant(server, 'READ_MS', serverFile);
const allReadMs = constant(server, 'GRAPH_CLOUD_ALL_READ_MS', serverFile);
const graceMs = constant(server, 'STOPPED_COUNT_MS', serverFile);
const giveUpMs = constant(read('client', 'src', 'app', 'core', 'wait-give-up.ts'), 'WAIT_GIVE_UP_MS', 'client/src/app/core/wait-give-up.ts');
const allWaitMs = constant(read('client', 'src', 'app', 'pages', 'graph', 'graph-cloud-read.ts'), 'ALL_WAIT_MS', 'client/src/app/pages/graph/graph-cloud-read.ts');

describe('a client wait covers the graph cloud read', () => {
  it('the default read: its deadline plus the grace to count what it cut stays under the client give-up', () => {
    assert.ok(readMs + graceMs < giveUpMs, `${readMs} + ${graceMs} ms must stay under WAIT_GIVE_UP_MS ${giveUpMs} ms`);
  });
  it('Load all: the all=1 deadline plus the grace stays under ALL_WAIT_MS', () => {
    assert.ok(allReadMs + graceMs < allWaitMs, `${allReadMs} + ${graceMs} ms must stay under ALL_WAIT_MS ${allWaitMs} ms`);
  });
});
