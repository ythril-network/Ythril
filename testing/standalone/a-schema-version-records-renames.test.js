/**
 * A schema version records which types, properties and edge labels were renamed, so a diff of two versions shows a rename (Q-1009, bundle-397).
 *
 * ## The contract
 *
 * - The schema carries the history itself: a renamed type and a renamed property hold `renamedFrom`, their earlier names, newest first, at most
 *   `RENAMED_FROM_MAX`. It is part of the type, so it is in the version text and its fingerprint, and travels wherever the schema does.
 * - `recordRenames({ base, incoming, merged, steps })` (schema package, internal): the merged meta with `renamedFrom` written from the write's
 *   `renameType` / `renameProperty` steps, and the list of what it recorded. An edge label is a type of kind `edge`, so its rename is a
 *   `renameType` there. A step whose new name the base already declared is a merge of two names, not a rename, and is not recorded. A type or
 *   property the body names without `renamedFrom` keeps the base's list (a PATCH replaces a named type whole); a body that states it sets it.
 * - `schemaVersionDiff(from, to).renames`: `[{ kind, type, property?, from, to }]` for every name one side holds and the other does not where
 *   either side's `renamedFrom` names the other, so a chain over any number of versions resolves in both directions. A removal plus an
 *   addition with no `renamedFrom` is no rename.
 *
 * ## Seen red
 *
 * At 2c45e21e9: `recordRenames` is not exported, `renamedFrom` is refused by the schema body (`.strict()`), and the diff has no `renames`.
 *
 * Run: node --test testing/standalone/a-schema-version-records-renames.test.js (after npm run build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const internal = await import('../../schema/dist/internal.js');
const { schemaFingerprintTextOf, parseSpaceMeta } = internal;
const { schemaVersionDiff } = await import('../../server/dist/spaces/schema-diff.js');

const record = (args) => {
  assert.equal(typeof internal.recordRenames, 'function', 'recordRenames is not exported by the schema package');
  return internal.recordRenames(args);
};
const ent = (types) => ({ typeSchemas: { entity: types } });
const textOf = (meta) => schemaFingerprintTextOf(meta);
const person = (props) => ({ propertySchemas: props });

describe('a rename step is recorded in the schema it leads to', () => {
  it('a property rename writes renamedFrom on the new property, and the version text holds it', () => {
    const base = ent({ Person: person({ fullName: { type: 'string' } }) });
    const incoming = ent({ Person: person({ name: { type: 'string' } }) });
    const steps = [{ op: 'renameProperty', kind: 'entity', type: 'Person', from: 'fullName', to: 'name' }];
    const { meta, recorded } = record({ base, incoming, merged: incoming, steps });
    assert.deepEqual(meta.typeSchemas.entity.Person.propertySchemas.name.renamedFrom, ['fullName']);
    assert.deepEqual(recorded, [{ kind: 'entity', type: 'Person', property: 'name', from: 'fullName', to: 'name' }]);
    assert.match(textOf(meta), /"renamedFrom":\["fullName"\]/);
    assert.equal(parseSpaceMeta(meta).ok, true, 'the schema body takes renamedFrom');
  });

  it('a type rename and an edge-label rename write renamedFrom on the new type', () => {
    const base = { typeSchemas: { entity: { Human: {} }, edge: { knows: {} } } };
    const merged = { typeSchemas: { entity: { Person: {} }, edge: { knew: {} } } };
    const steps = [{ op: 'renameType', kind: 'entity', from: 'Human', to: 'Person' }, { op: 'renameType', kind: 'edge', from: 'knows', to: 'knew' }];
    const { meta, recorded } = record({ base, incoming: merged, merged, steps });
    assert.deepEqual(meta.typeSchemas.entity.Person.renamedFrom, ['Human']);
    assert.deepEqual(meta.typeSchemas.edge.knew.renamedFrom, ['knows']);
    assert.deepEqual(recorded.map(r => `${r.kind}:${r.from}>${r.to}`), ['entity:Human>Person', 'edge:knows>knew']);
    assert.equal(parseSpaceMeta(meta).ok, true, 'the schema body takes renamedFrom on a type');
  });

  it('a rename onto a name the base already declared is a merge and is not recorded', () => {
    const base = ent({ Person: person({ fullName: { type: 'string' }, name: { type: 'string' } }), Human: {}, Being: {} });
    const merged = ent({ Person: person({ name: { type: 'string' } }), Being: {} });
    const steps = [{ op: 'renameProperty', kind: 'entity', type: 'Person', from: 'fullName', to: 'name' }, { op: 'renameType', kind: 'entity', from: 'Human', to: 'Being' }];
    const { meta, recorded } = record({ base, incoming: merged, merged, steps });
    assert.equal(meta.typeSchemas.entity.Person.propertySchemas.name.renamedFrom, undefined);
    assert.equal(meta.typeSchemas.entity.Being.renamedFrom, undefined);
    assert.deepEqual(recorded, []);
  });

  it('a later edit that names the type without renamedFrom keeps the history; one that states it sets it', () => {
    const base = ent({ Person: { description: 'a', renamedFrom: ['Human'], propertySchemas: { name: { type: 'string', renamedFrom: ['fullName'] } } } });
    const incoming = ent({ Person: { description: 'b', propertySchemas: { name: { type: 'string' } } } });
    const kept = record({ base, incoming, merged: incoming, steps: [] }).meta.typeSchemas.entity.Person;
    assert.deepEqual(kept.renamedFrom, ['Human']);
    assert.deepEqual(kept.propertySchemas.name.renamedFrom, ['fullName']);
    const cleared = ent({ Person: { renamedFrom: [], propertySchemas: { name: { type: 'string', renamedFrom: [] } } } });
    const set = record({ base, incoming: cleared, merged: cleared, steps: [] }).meta.typeSchemas.entity.Person;
    assert.deepEqual(set.renamedFrom, []);
    assert.deepEqual(set.propertySchemas.name.renamedFrom, []);
  });

  it('a second rename puts the newer name first and keeps the list bounded', () => {
    const max = internal.RENAMED_FROM_MAX;
    assert.equal(typeof max, 'number', 'RENAMED_FROM_MAX is not exported');
    const older = Array.from({ length: max }, (_, i) => `n${i}`);
    const base = ent({ B: { renamedFrom: older } });
    const merged = ent({ D: {} });
    const { meta } = record({ base, incoming: merged, merged, steps: [{ op: 'renameType', kind: 'entity', from: 'B', to: 'D' }] });
    assert.deepEqual(meta.typeSchemas.entity.D.renamedFrom, ['B', ...older.slice(0, max - 1)]);
  });

  // Review of bundle-397, finding 1: a name declared again is a new thing, so no list keeps it as an earlier name.
  it('a name the schema declares again leaves every earlier-name list of its kind or type', () => {
    const base = ent({ B: { renamedFrom: ['A'], propertySchemas: { q: { type: 'string', renamedFrom: ['p'] } } } });
    const merged = ent({ A: {}, B: { renamedFrom: ['A'], propertySchemas: { q: { type: 'string', renamedFrom: ['p'] }, p: { type: 'string' } } } });
    const { meta } = record({ base, incoming: ent({ A: {}, B: merged.typeSchemas.entity.B }), merged, steps: [] });
    assert.deepEqual(meta.typeSchemas.entity.B.renamedFrom, [], 'B still names A, which is declared again');
    assert.deepEqual(meta.typeSchemas.entity.B.propertySchemas.q.renamedFrom, [], 'q still names p, which B declares again');
  });

  // Finding 2: a rename onto a type the base declares is a merge, and the target keeps its own history.
  it('a merge into a declared type keeps the target\'s own history, never the source\'s', () => {
    const base = ent({ A: { renamedFrom: ['Z'] }, B: { renamedFrom: ['Y'], propertySchemas: { n: { type: 'string', renamedFrom: ['m'] } } } });
    const merged = ent({ B: { propertySchemas: { n: { type: 'string' } } } });
    const { meta } = record({ base, incoming: merged, merged, steps: [{ op: 'renameType', kind: 'entity', from: 'A', to: 'B' }] });
    assert.deepEqual(meta.typeSchemas.entity.B.renamedFrom, ['Y']);
    assert.deepEqual(meta.typeSchemas.entity.B.propertySchemas.n.renamedFrom, ['m']);
  });
});

describe('the diff of two versions names a rename', () => {
  const v1 = ent({ A: person({ fullName: { type: 'string' } }) });
  const v2 = ent({ B: { renamedFrom: ['A'], propertySchemas: { name: { type: 'string', renamedFrom: ['fullName'] } } } });
  const v3 = ent({ D: { renamedFrom: ['B', 'A'], propertySchemas: { label: { type: 'string', renamedFrom: ['name', 'fullName'] } } } });

  it('a recorded rename is named with its old and new name, and the records still differ', () => {
    const d = schemaVersionDiff(textOf(v1), textOf(v2));
    assert.deepEqual(d.renames, [
      { kind: 'entity', type: 'B', from: 'A', to: 'B' },
      { kind: 'entity', type: 'B', property: 'name', from: 'fullName', to: 'name' },
    ]);
    assert.ok(d.types.some(t => t.type === 'A' && t.changes.some(c => c.class === 'structural')), 'the old type is still a structural change');
  });

  it('a chain over three versions resolves, in both directions', () => {
    assert.deepEqual(schemaVersionDiff(textOf(v1), textOf(v3)).renames, [
      { kind: 'entity', type: 'D', from: 'A', to: 'D' },
      { kind: 'entity', type: 'D', property: 'label', from: 'fullName', to: 'label' },
    ]);
    assert.deepEqual(schemaVersionDiff(textOf(v3), textOf(v1)).renames, [
      { kind: 'entity', type: 'A', from: 'D', to: 'A' },
      { kind: 'entity', type: 'A', property: 'fullName', from: 'label', to: 'fullName' },
    ]);
  });

  it('a removal plus an addition with no renamedFrom is no rename', () => {
    assert.deepEqual(schemaVersionDiff(textOf(v1), textOf(ent({ C: person({ other: { type: 'string' } }) }))).renames, []);
    assert.deepEqual(schemaVersionDiff(textOf(v1), textOf(v1)).renames, []);
  });

  // Finding 6: a forward match ranked by its place in renamedFrom wins over a backward one, and a property rename is not a type's history.
  it('the newest earlier name is paired first, and a type\'s narrowed diff holds no other type\'s property rename', async () => {
    const a = ent({ A: {}, C: {} });
    const b = ent({ D: { renamedFrom: ['C', 'A'] } });
    assert.deepEqual(schemaVersionDiff(textOf(a), textOf(b)).renames, [{ kind: 'entity', type: 'D', from: 'C', to: 'D' }]);
    const { narrowedDiff } = await import('../../server/dist/spaces/schema-diff.js');
    const x = ent({ status: {}, Task: person({ status: { type: 'string' } }) });
    const y = ent({ status: {}, Task: person({ state: { type: 'string', renamedFrom: ['status'] } }) });
    assert.deepEqual(narrowedDiff(schemaVersionDiff(textOf(x), textOf(y)), 'entity', 'status').renames, []);
  });

  it('an edge-label rename is named under kind edge', () => {
    const a = { typeSchemas: { edge: { knows: {} } } };
    const b = { typeSchemas: { edge: { knew: { renamedFrom: ['knows'] } } } };
    assert.deepEqual(schemaVersionDiff(textOf(a), textOf(b)).renames, [{ kind: 'edge', type: 'knew', from: 'knows', to: 'knew' }]);
  });
});
