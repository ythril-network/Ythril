/**
 * A switch of RDF waits for the stored-edge count at most its bound, and a count that does not answer is a count not made (bundle-276 final
 * review, L1.2).
 *
 * ## What it prevents
 *
 * The write that moves the switch answers a warning with the count of the space's `sameAs` and `differentFrom` edges, and the count ran inside
 * the request with only a store-side bound (`maxTimeMS`): a store that stopped answering held the request for as long as the driver waited. The
 * request now waits at most the bound itself, and the row says `counted: false` and carries no `storedEdges`, the same as a count that failed.
 *
 * ## Seen red
 *
 * On the unchanged code the count handed in is never used (the function reads the store itself), so the count is not asked and the first
 * assertion fails.
 *
 * Run: node --test testing/standalone/a-rdf-switch-count-that-never-answers-is-no-count.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const BOUND_MS = 50;
const SLACK_MS = 2000;

let counting;
before(async () => { counting = await import('../../server/dist/spaces/rdf-fixed-edge-count.js'); });

const move = () => counting.rdfSwitchMoveOf(false, { entity: { Cat: { subTypeOf: ['Animal'] }, Animal: {} } });

describe('the stored-edge count of a switch is bounded', () => {
  it('a count that never answers ends at the bound: counted:false, no storedEdges, and the request is not held', async () => {
    let asked = 0;
    const started = Date.now();
    const row = await counting.rdfSwitchWarningOf('probe', move(), true, () => { asked++; return new Promise(() => { /* never */ }); }, BOUND_MS);
    assert.equal(asked, 1, 'the count handed in was not asked');
    assert.ok(Date.now() - started < SLACK_MS, `the request waited ${Date.now() - started} ms for a count bounded at ${BOUND_MS} ms`);
    assert.equal(row?.counted, false, JSON.stringify(row));
    assert.equal(row?.storedEdges, undefined, 'a count nobody made was named');
  });

  it('a count that fails is the same row', async () => {
    const row = await counting.rdfSwitchWarningOf('probe', move(), true, () => Promise.reject(new Error('store down')), BOUND_MS);
    assert.equal(row?.counted, false);
    assert.equal(row?.storedEdges, undefined);
  });

  it('a count that answers in time is named', async () => {
    const row = await counting.rdfSwitchWarningOf('probe', move(), true, async () => ({ sameAs: 3, differentFrom: 1 }), BOUND_MS);
    assert.equal(row?.counted, true, JSON.stringify(row));
    assert.deepEqual(row?.storedEdges, { sameAs: 3, differentFrom: 1 });
  });
});
