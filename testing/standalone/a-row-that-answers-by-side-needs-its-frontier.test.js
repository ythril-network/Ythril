/**
 * A row whose stored label answers under a name on one side of the read and as stored on the other cannot be answered without the frontier it
 * was read through (Q-778 A3, final lens T3).
 *
 * ## What it prevents
 *
 * `answeredEdge` reads the side the edge was reached on from the frontier. A reader that dropped the frontier would pick a name its side never
 * asked, silently: the walk's answers would then carry the wrong label. The function throws instead, and answers alike on every side without one.
 *
 * ## The rows
 *
 * - A label answering by side, no frontier: throws, naming the label.
 * - The same label with a frontier: the name of the side the edge was read on, and as stored on the other.
 * - A label answering alike on both sides needs no frontier.
 *
 * Run: node --test testing/standalone/a-row-that-answers-by-side-needs-its-frontier.test.js   (after the server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let answeredEdge;
before(async () => { ({ answeredEdge } = await import('../../server/dist/brain/resolved-narrowing.js')); });

const edge = { _id: 'e1', from: 'a', to: 'b', label: 'owns' };
const resolved = (answerAs) => ({
  spaceId: 's', clauses: [{ side: 'from', labels: ['owns'] }, { side: 'to', labels: ['owns'] }], answerAs: new Map([['owns', answerAs]]), key: 'k',
});

describe('answeredEdge of a label that answers by side', () => {
  it('throws without a frontier, naming the label', () => {
    assert.throws(() => answeredEdge(edge, resolved({ from: 'ownedBy', to: null })), /"owns" answers by the side it is read on; hand in the frontier/);
  });

  it('with the frontier it answers under the name of the side the edge was reached on, and as stored on the other', () => {
    const r = resolved({ from: 'ownedBy', to: null });
    const viaFrom = answeredEdge(edge, r, new Set(['a']));
    assert.equal(viaFrom.label, 'ownedBy');
    assert.deepEqual([viaFrom.from, viaFrom.to], ['b', 'a']);
    assert.equal(answeredEdge(edge, r, new Set(['b'])), edge, 'read on the side that asked no inverse name, the stored row itself');
  });

  it('a label that answers alike on both sides needs no frontier', () => {
    const out = answeredEdge(edge, resolved({ from: 'ownedBy', to: 'ownedBy' }));
    assert.equal(out.label, 'ownedBy');
  });
});
