/**
 * A Convert run takes the renames the schema records as its steps, without the caller restating them (Q-1011, bundle-397; builds on Q-1009).
 *
 * ## The contract
 *
 * - `recordedRenameSteps(meta, stated)` (schema package, internal): the conversion steps the schema's `renamedFrom` lists stand for. Each earlier
 *   name of a type becomes a `renameType` to the type's current name, each earlier name of a property a `renameProperty` to it, so a chain of
 *   renames resolves in one step from any older name. An earlier name the schema declares again (a name reused) is no source. A stated step on
 *   the same source wins: no recorded step is made for it.
 * - `convertedRecord` with those steps turns a record written under any older version into the current shape. A record that holds two earlier
 *   names of one property is not convertible (`both_set`): one value never silently replaces the other.
 *
 * ## Seen red
 *
 * At acd5319d7 (Q-1009 on 6e194bc83): `recordedRenameSteps` is not exported, and `convertedRecord` writes the second of two renames into one
 * property over the first.
 *
 * Run: node --test testing/standalone/a-convert-run-takes-the-renames-the-schema-records.test.js (after npm run build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const internal = await import('../../schema/dist/internal.js');
const { convertedRecord } = internal;

const steps = (meta, stated = []) => {
  assert.equal(typeof internal.recordedRenameSteps, 'function', 'recordedRenameSteps is not exported by the schema package');
  return internal.recordedRenameSteps(meta, stated);
};
const NEVER = () => { throw new Error('no split here'); };

/** Version 3 of a schema whose type was `creature`, then `being`, now `person`, and whose `fullName` became `name`, then `label`. */
const V3 = {
  typeSchemas: {
    entity: {
      person: { renamedFrom: ['being', 'creature'], propertySchemas: { label: { type: 'string', renamedFrom: ['name', 'fullName'] } } },
      animal: {},
    },
    edge: { knew: { renamedFrom: ['knows'] } },
  },
};

describe('the steps a schema records', () => {
  it('each earlier name of a type and of a property is one step to its current name, so a chain resolves from any version', () => {
    assert.deepEqual(steps(V3), [
      { op: 'renameType', kind: 'entity', from: 'being', to: 'person' },
      { op: 'renameType', kind: 'entity', from: 'creature', to: 'person' },
      { op: 'renameProperty', kind: 'entity', type: 'person', from: 'name', to: 'label' },
      { op: 'renameProperty', kind: 'entity', type: 'person', from: 'fullName', to: 'label' },
      { op: 'renameType', kind: 'edge', from: 'knows', to: 'knew' },
    ]);
  });

  it('a step the caller states on the same source wins, and no recorded step is made for it', () => {
    const stated = [{ op: 'renameType', kind: 'entity', from: 'creature', to: 'animal' }, { op: 'renameProperty', kind: 'entity', type: 'person', from: 'name', to: 'label' }];
    assert.deepEqual(steps(V3, stated), [
      { op: 'renameType', kind: 'entity', from: 'being', to: 'person' },
      { op: 'renameProperty', kind: 'entity', type: 'person', from: 'fullName', to: 'label' },
      { op: 'renameType', kind: 'edge', from: 'knows', to: 'knew' },
    ]);
  });

  it('an earlier name the schema declares again is no source, and a schema with no renamedFrom records no step', () => {
    const reused = structuredClone(V3);
    reused.typeSchemas.entity.being = {};
    reused.typeSchemas.entity.person.propertySchemas.name = { type: 'string' };
    const got = steps(reused);
    assert.ok(!got.some(s => s.from === 'being' || s.from === 'name'), JSON.stringify(got));
    assert.ok(got.some(s => s.from === 'creature') && got.some(s => s.from === 'fullName'), 'the names not reused are still sources');
    assert.deepEqual(steps({ typeSchemas: { entity: { person: { propertySchemas: { label: { type: 'string' } } } } } }), []);
  });
});

describe('a record written under an older version, converted by them', () => {
  it('a record of version 1 and one of version 2 both take the current shape', () => {
    const recorded = steps(V3);
    assert.deepEqual(convertedRecord(recorded, 'entity', { type: 'creature', properties: { fullName: 'Ann' } }, NEVER),
      { type: 'person', set: { label: 'Ann' }, unset: ['fullName'] });
    assert.deepEqual(convertedRecord(recorded, 'entity', { type: 'being', properties: { name: 'Bo' } }, NEVER),
      { type: 'person', set: { label: 'Bo' }, unset: ['name'] });
    assert.deepEqual(convertedRecord(recorded, 'edge', { label: 'knows', properties: {} }, NEVER), { type: 'knew', set: {}, unset: [] });
  });

  it('a record holding two earlier names of one property is not convertible, never one value written over the other', () => {
    const twoNames = [
      { op: 'renameProperty', kind: 'entity', type: 'person', from: 'name', to: 'label' },
      { op: 'renameProperty', kind: 'entity', type: 'person', from: 'fullName', to: 'label' },
    ];
    assert.deepEqual(convertedRecord(twoNames, 'entity', { type: 'person', properties: { name: 'a', fullName: 'b' } }, NEVER), { notConvertible: 'both_set' });
  });
});
