/**
 * A deleted space's star snapshot leaves memory with the space (Q-961 S15 fix round 6, finding B1;
 * `server/src/rdf/triple-index/forget-space.ts`, `spaces/lifecycle.ts`).
 *
 * ## The rule
 *
 * What a space held in memory goes when the space is deleted: its triple index is not served, and its data is not kept, to the end of the process. The star path
 * keeps a snapshot of a space's index (its quads, its terms, the recent applies); the one signal that drops it is `tripleIndexReplaced` (`index-replaced.ts`), and
 * the deletion of a space reaches the follower's other state through `forgetTripleIndexOfSpace` alone: the snapshot stayed until the least recently used one was
 * evicted or the process restarted, and it holds the deleted space's statements (a privacy defect when `sparql.starPath` is not `off`).
 *
 * ## The case
 *
 * A star query loads the snapshot of a space; the deletion's one call, `forgetTripleIndexOfSpace`, leaves no snapshot of it.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-deleted-spaces-star-snapshot-is-dropped-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { setStarPath, untilSnapshotCurrent } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r6-forget';
let sp;

describe('a deleted space\'s star snapshot is dropped', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-r6-forget', S);
    setStarPath(sp.d, 'on');
  });
  after(async () => { await sp?.d.close(); });

  it('the snapshot a star query loaded is gone once the space\'s index state is forgotten', async () => {
    const { heldStarSnapshot } = await import('../../server/dist/rdf/star/engine.js');
    const { forgetTripleIndexOfSpace } = await import('../../server/dist/rdf/triple-index/forget-space.js');
    await untilSnapshotCurrent(sp.d, S, () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`));
    assert.ok(heldStarSnapshot(S) !== undefined, 'a star query loaded the space\'s snapshot');
    forgetTripleIndexOfSpace(S);
    assert.equal(heldStarSnapshot(S), undefined, 'the deleted space\'s snapshot is still held');
  });
});
