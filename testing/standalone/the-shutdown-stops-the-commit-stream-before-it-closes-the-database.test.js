/**
 * The shutdown stops this process's change stream before it closes the database (Q-961 S15 fix round, review finding F7;
 * `server/src/rdf/triple-index/commit-stream.ts` `stopCommitStream`, `server/src/shutdown.ts`).
 *
 * ## The defect it prevents
 *
 * The stream is one long-lived cursor over the database. `stopCommitStream` stated "the shutdown, before the database closes" in its docblock and had no
 * caller, so a shutdown closed the client under a cursor that was awaiting its next batch: the loop ended in an error path (a warning about a stream that
 * stopped) at every planned shutdown. The stream is no scheduled job, so `every-started-job-is-stopped-at-shutdown` does not see it.
 *
 * ## What it holds
 *
 * The shutdown sequence (`runShutdown`, found by `_shutdown-sequence.mjs`, comments stripped) calls `stopCommitStream(` and does so before its `closeMongo(`
 * call; and `commit-stream.ts` exports the function it calls. Read from the tree, never from a list.
 *
 * ## Seen red
 *
 * On the base, where no file called `stopCommitStream`; then the call moved after `closeMongo(`.
 *
 * Run: node --test testing/standalone/the-shutdown-stops-the-commit-stream-before-it-closes-the-database.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shutdownSequenceOf } from './_shutdown-sequence.mjs';
import { stripComments } from './_strip-comments.mjs';
import { REPO_ROOT } from './_sources.mjs';

const read = (path) => stripComments(readFileSync(`${REPO_ROOT}/${path}`, 'utf8'));

describe('the shutdown stops the commit stream before it closes the database', () => {
  it('runShutdown calls stopCommitStream, and before closeMongo', () => {
    const body = shutdownSequenceOf(read('server/src/shutdown.ts'));
    const stop = body.search(/\bstopCommitStream\s*\(/);
    const close = body.search(/\bcloseMongo\s*\(/);
    assert.ok(close > -1, 'the shutdown sequence closes the database');
    assert.ok(stop > -1, 'the shutdown sequence never stops the change stream: its cursor is closed under it by the database closing');
    assert.ok(stop < close, 'the shutdown sequence stops the change stream after it closed the database');
  });

  it('commit-stream.ts exports the function the shutdown calls', () => {
    assert.match(read('server/src/rdf/triple-index/commit-stream.ts'), /export\s+(?:async\s+)?function\s+stopCommitStream\s*\(/);
  });
});
