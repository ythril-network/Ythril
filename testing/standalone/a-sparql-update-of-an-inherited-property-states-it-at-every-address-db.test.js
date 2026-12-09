/**
 * A SPARQL Update of a property a record holds at several addresses states it at all of them (bundle-277, R4-1, R4-2; the H2 design answer).
 *
 * ## The rule
 *
 * A property a type inherits is written at the address of every type that names it (`Employee subTypeOf [Person, Worker]`, both declaring `name2`:
 * `Person#name2` and `Worker#name2`). One field shown at several addresses is one value, so a statement of it at ANY of its addresses applies to
 * every address: a removal removes the field's value wherever the record states it, an insert states it everywhere.
 *
 * ## The defects this prevents
 *
 * - R4-1 `DELETE DATA {<e> Person#name2 "a"}; INSERT DATA {<e> Person#name2 "b"}` left `Worker#name2 "a"` beside `Person#name2 "b"`: the translator named
 *   `inherited-values-differ`, left the property out in a warn space, and the removal then deleted the property: the record ended with no `name2`.
 *   In a strict space the Update was refused.
 * - R4-2 `DELETE DATA {<e> Person#name2 "a"}` was counted taken and changed nothing: `Worker#name2` still gave the value.
 *
 * Both spaces run in one harness (two harnesses cannot share a process).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-update-of-an-inherited-property-states-it-at-every-address-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf } from './_sparql-doors.mjs';

const skip = await mongoSkipReason();
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = {
  entity: {
    Person: { propertySchemas: { name2: { type: 'string' } } },
    Worker: { propertySchemas: { name2: { type: 'string' } } },
    Employee: { subTypeOf: ['Person', 'Worker'] },
  },
};
const MODES = ['warn', 'strict'];
const spaceOf = (mode) => `h2${mode}`;
const at = (space, id) => `${baseOf(space)}entity/${id}`;
const addr = (space, type) => `<${baseOf(space)}vocab/entity/${type}#name2>`;
const employee = (space) => ({ _id: 'e1', spaceId: space, name: 'Eve', type: 'Employee', properties: { name2: 'a' }, seq: 1, createdAt: STAMP, updatedAt: STAMP });

describe('a SPARQL Update of an inherited property, in a warn and in a strict space (R4-1, R4-2)', { skip }, () => {
  let d, key;
  before(async () => {
    d = await openSparqlDoors({ suite: 'h2-update', spaces: MODES.map(mode => ({ id: spaceOf(mode), meta: rdfMeta(spaceOf(mode), { typeSchemas: SCHEMAS, validationMode: mode }) })) });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces(MODES.map(mode => ({ id: spaceOf(mode) })));
    key = (await d.mint('h2-update-admin', {}, { admin: true })).key;
  });
  after(async () => { await d?.close(); });

  for (const mode of MODES) {
    const space = spaceOf(mode);
    const seed = async () => {
      await d.col(d.spaceCollection(space, 'entities')).deleteMany({});
      await d.seed(space, 'entity', [employee(space)]);
    };
    const nameOf = async () => (await d.col(d.spaceCollection(space, 'entities')).findOne({ _id: 'e1' }))?.properties?.name2;
    const e = `<${at(space, 'e1')}>`;
    const update = (text) => d.sparqlUpdate('rest', key, space, text);
    const said = (a) => `${a.status} ${a.code} ${(a.text ?? '').slice(0, 400)}`;

    it(`R4-1 (${mode}): DELETE DATA at Person#name2 with INSERT DATA of another value at it leaves the new value`, async () => {
      await seed();
      const a = await update(`DELETE DATA { ${e} ${addr(space, 'Person')} "a" }; INSERT DATA { ${e} ${addr(space, 'Person')} "b" }`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await nameOf(), 'b', 'the record does not hold the inserted value of name2');
    });

    it(`R4-2 (${mode}): DELETE DATA at Person#name2 alone removes the value, and the record no longer states it at Worker#name2`, async () => {
      await seed();
      const a = await update(`DELETE DATA { ${e} ${addr(space, 'Person')} "a" }`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await nameOf(), undefined, 'the value of name2 is still stored');
      const ask = await d.sparqlGet(key, space, `ASK { ${e} ${addr(space, 'Worker')} "a" }`, {}, { Accept: 'application/sparql-results+json' });
      assert.equal(ask.body?.boolean, false, `the record still states Worker#name2: ${(ask.text ?? '').slice(0, 200)}`);
    });

    it(`R4-2 (${mode}): DELETE DATA at the second address (Worker#name2) removes the value too`, async () => {
      await seed();
      const a = await update(`DELETE DATA { ${e} ${addr(space, 'Worker')} "a" }`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await nameOf(), undefined, 'the value of name2 is still stored');
    });

    it(`(${mode}) INSERT DATA of a first value at one address stores it (green before the fix: the control)`, async () => {
      await seed();
      await d.col(d.spaceCollection(space, 'entities')).updateOne({ _id: 'e1' }, { $set: { properties: {} } });
      const a = await update(`INSERT DATA { ${e} ${addr(space, 'Worker')} "c" }`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await nameOf(), 'c', 'the inserted value is not stored');
    });
  }
});
