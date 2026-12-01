/**
 * Every door that writes a space's own schema keeps a type's and a property's earlier names when the body leaves them out (Q-1009, bundle-397;
 * review of bundle-397, finding 3).
 *
 * ## The rule
 *
 * `renamedFrom` is history the server writes from a rename. A body that names a type without it (an editor sends back what it shows) keeps
 * the stored list; a body that states it sets it. `PATCH /api/spaces/:id` held this through the planner; the full-schema `PUT
 * /api/spaces/:id/schema` and the single-type `PUT /api/spaces/:id/meta/typeSchemas/:kt/:name` (the one the Schema tab uses) wrote the
 * body as it came, so on a space in no network the history was erased.
 *
 * ## Seen red
 *
 * At 322cdbbc9: both PUT doors store the type without `renamedFrom`.
 *
 * Run: node --test testing/standalone/every-schema-door-keeps-the-earlier-names-db.test.js (test Mongo up, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-keeps-earlier-names-');
const skip = await mongoSkipReason();
const SPACE = 'renamed';
const AUTH = { rights: { instanceAdmin: true, perSpace: {} } };
const META = Object.freeze({
  typeSchemas: { entity: { Person: { renamedFrom: ['Human'], propertySchemas: { label: { type: 'string', renamedFrom: ['fullName'] } } } } },
});

describe('every door that writes the own schema keeps the earlier names a body leaves out', { skip }, () => {
  let inst, spacesRouter, getConfig;
  before(async () => {
    await openTestMongo('keeps_earlier_names');
    inst = await bootSchemaInstance(dir, {
      spaces: [{ id: SPACE, label: 'Renamed', folders: [], meta: structuredClone(META) }, { id: 'general', label: 'General', builtIn: true, folders: [] }],
    });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
  });
  after(async () => { inst?.close(); await closeTestMongo(); });

  const person = () => getConfig().spaces.find(s => s.id === SPACE).meta.typeSchemas.entity.Person;
  const route = (method, path, params, body) => callRoute(spacesRouter, method, path, { params, body, authToken: AUTH });

  it('PUT /api/spaces/:id/meta/typeSchemas/:kt/:name keeps them', async () => {
    const r = await route('put', '/:id/meta/typeSchemas/:knowledgeType/:typeName', { id: SPACE, knowledgeType: 'entity', typeName: 'Person' },
      { description: 'edited in the Schema tab', propertySchemas: { label: { type: 'string' } } });
    // callRoute reports no status when the route answered with res.json alone: a 200.
    assert.ok((r.status ?? 200) < 300, `the write was refused: ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(person().description, 'edited in the Schema tab', 'the write did not land');
    assert.deepEqual(person().renamedFrom, ['Human']);
    assert.deepEqual(person().propertySchemas.label.renamedFrom, ['fullName']);
  });

  it('PUT /api/spaces/:id/schema keeps them', async () => {
    const r = await route('put', '/:id/schema', { id: SPACE },
      { typeSchemas: { entity: { Person: { description: 'replaced whole', propertySchemas: { label: { type: 'string' } } } } } });
    assert.ok((r.status ?? 200) < 300, `the write was refused: ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(person().description, 'replaced whole', 'the write did not land');
    assert.deepEqual(person().renamedFrom, ['Human']);
    assert.deepEqual(person().propertySchemas.label.renamedFrom, ['fullName']);
  });
});
