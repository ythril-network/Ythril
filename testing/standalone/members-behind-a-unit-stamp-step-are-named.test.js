/**
 * A write whose conversion carries a step an earlier release does not run names the members that predate it (Q-1002): a changed usual unit
 * adds `stampUnit`, which a member before 6.6.0 keeps on the round and never runs (`docs/integration-guide/06e-converting-records.md`), so its
 * own unit-less copies are converted only when a stamped copy arrives from a member that ran it. The writer is told who they are, as it is
 * told of a new key (`sync/meta-skew.ts`).
 *
 * ## What is held
 *
 * - `NEW_CONVERSION_OPS` names every op of the step union with the release that first runs it; `stampUnit` is 6.6.0.
 * - `membersBehindConversionSteps(steps, networks)` names a member that reports 6.5.7 and one never heard from, once each across two networks,
 *   and leaves out a member on 6.6.0; no step names nobody.
 *
 * Seen red on b8f864e95: `meta-skew.ts` has no table of conversion ops.
 *
 * Run: node --test testing/standalone/members-behind-a-unit-stamp-step-are-named.test.js (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const skew = await import('../../server/dist/sync/meta-skew.js');
const STAMP = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };
const member = (instanceId, version) => ({ instanceId, label: instanceId, ...(version ? { version, versionCheckedAt: '2026-12-01T00:00:00.000Z' } : {}) });

describe('members behind a unit-stamp step are named', () => {
  it('the table names stampUnit with the release that first runs it', () => {
    assert.equal(skew.NEW_CONVERSION_OPS?.stampUnit, '6.6.0', 'meta-skew.ts has no NEW_CONVERSION_OPS row for stampUnit');
  });

  it('a member on 6.5.7 and one never heard from are named once each; a member on 6.6.0 is not', () => {
    assert.equal(typeof skew.membersBehindConversionSteps, 'function', 'meta-skew.ts exports no membersBehindConversionSteps');
    const networks = [
      { id: 'n1', members: [member('old', '6.5.7'), member('new', '6.6.0'), member('silent')] },
      { id: 'n2', members: [member('old', '6.5.7')] },
    ];
    const out = skew.membersBehindConversionSteps([STAMP], networks);
    assert.equal(out.length, 1);
    assert.equal(out[0].since, '6.6.0');
    assert.deepEqual(out[0].keys, ['convertRecords.steps.stampUnit']);
    assert.deepEqual(out[0].members.map(m => [m.label, m.neverHeardFrom]).sort(), [['old', false], ['silent', true]]);
  });

  it('no step names nobody, and a member current for every step is not named', () => {
    const networks = [{ id: 'n1', members: [member('old', '6.5.7')] }];
    assert.deepEqual(skew.membersBehindConversionSteps([], networks), []);
    assert.deepEqual(skew.membersBehindConversionSteps([STAMP], [{ id: 'n1', members: [member('new', '6.6.0')] }]), []);
  });
});
