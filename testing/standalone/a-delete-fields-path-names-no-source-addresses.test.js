/**
 * `deleteFields` refuses `sourceAddresses` by name (Q-967, design D1): the field is written only by an RDF import's and an Update's trusted change
 * set, so a request that names it must be told it cannot, never accepted and ignored ("nothing happened and nobody said so", `brain/delete-fields.ts`).
 *
 * Run: node --test testing/standalone/a-delete-fields-path-names-no-source-addresses.test.js (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('a deleteFields path may not name the source addresses', () => {
  it('validateDeleteFields refuses the field and a path under it, naming the field', async () => {
    const { validateDeleteFields, refuseUndeletableFields } = await import('../../server/dist/brain/delete-fields.js');
    for (const path of ['sourceAddresses', 'sourceAddresses.0']) {
      const verdict = validateDeleteFields([path]);
      assert.equal(verdict.ok, false, `'${path}' was accepted`);
      assert.match(verdict.error, /sourceAddresses/);
      assert.throws(() => refuseUndeletableFields([path]), /sourceAddresses/, `a planner took '${path}'`);
    }
    assert.equal(validateDeleteFields(['properties.sourceAddresses']).ok, true, 'a property that happens to be spelled so is still deletable');
  });
});
