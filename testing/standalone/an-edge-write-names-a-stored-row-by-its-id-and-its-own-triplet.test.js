/**
 * A write names a stored edge row by its id only together with that row's own triplet (bundle-277 fix round 12, M12-1; review of db1ae9b98, F2;
 * `server/src/brain/write-plan/plan-edge.ts`, `edgeNamedBy`).
 *
 * ## The rule
 *
 * - A write that names no id is answered `null` and the read set is asked nothing: it finds its edge by its triplet, as every write does.
 * - A write whose id is the row stored under its own triplet is answered that row: one relationship stored as two rows (`Mia owns Fluffy`, and from
 *   before the declaration `Fluffy ownedBy Mia`) is told apart by the address the statement was made at.
 * - A write whose id names another row than the one under its own triplet is answered `null`: the id addresses, it never moves a write onto a row
 *   whose triplet it does not state.
 *
 * ## Seen red
 *
 * The id comparison is held by no other spec: the import's converge always carries the addressed row's own triplet, so dropping `row._id ===
 * sent.edgeId` from `edgeNamedBy` left every spec green (review F2). The third case below fails with it dropped (it answers E's row for E2's id).
 *
 * Run: node --test testing/standalone/an-edge-write-names-a-stored-row-by-its-id-and-its-own-triplet.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const planEdge = await import('../../server/dist/brain/write-plan/plan-edge.js').catch(() => ({}));
const edgeNamedBy = (...args) => {
  assert.equal(typeof planEdge.edgeNamedBy, 'function', 'edgeNamedBy is not exported by server/src/brain/write-plan/plan-edge.ts');
  return planEdge.edgeNamedBy(...args);
};

const E = { _id: 'own-e', from: 'mia', to: 'fluffy', label: 'owns' };
const E2 = { _id: 'owned-by-e', from: 'fluffy', to: 'mia', label: 'ownedBy' };

/** A read set holding both rows of one relationship, counting what it is asked. */
function view() {
  const rows = [E, E2];
  const asked = [];
  return {
    asked,
    triplet(t) {
      asked.push(t);
      return rows.find(r => r.from === t.from && r.to === t.to && r.label === t.label) ?? null;
    },
  };
}
const sent = (row, edgeId) => ({ from: row.from, to: row.to, label: row.label, opts: {}, ...(edgeId === undefined ? {} : { edgeId }) });

describe('edgeNamedBy', () => {
  it('a write that names no id is answered null, and the read set is asked nothing', () => {
    const v = view();
    assert.equal(edgeNamedBy(v, sent(E2)), null);
    assert.deepEqual(v.asked, []);
  });

  it('a write whose id is the row under its own triplet is that row, the second row of one relationship included', () => {
    assert.equal(edgeNamedBy(view(), sent(E2, E2._id)), E2);
    assert.equal(edgeNamedBy(view(), sent(E, E._id)), E);
  });

  it('a write whose id names another row than the one under its own triplet is answered null', () => {
    assert.equal(edgeNamedBy(view(), sent(E, E2._id)), null);
    assert.equal(edgeNamedBy(view(), sent(E2, E._id)), null);
  });

  it('a write whose triplet holds no row is answered null, whatever id it names', () => {
    assert.equal(edgeNamedBy(view(), { from: 'ada', to: 'bea', label: 'owns', opts: {}, edgeId: E._id }), null);
  });
});
