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
 * - R5-1 an Update that also retypes the record (`DELETE { <e> a Employee . <e> Person#name2 "a" } INSERT { <e> a Contractor . <e> Person#name2 "b" }`)
 *   turned the rule off: the old Worker#name2 stayed beside the new Person#name2, the reader named `inherited-values-differ` and the record lost
 *   name2 (strict: refused). A removed statement applies at every address of the OLD type, an inserted one at every address of the NEW type.
 * - R6-2 the NEW type was the first type the Update inserts, where the import gives the record the type it decides among every type statement the record
 *   keeps and inserts (schema types first, then the first address in code-unit order): an Update that inserted `Zed` beside a kept `Employee` read its
 *   statement at Zed's addresses, and stored a value from a statement its own answer does not take. The type is now decided by the translator's one rule.
 * - G1-3 the counts of the answer are of the statements the Update states, not of what it implies at the other addresses.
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
    Contractor: { subTypeOf: ['Person', 'Worker'] },
    Clerk: { subTypeOf: ['Person'] },
    Third: { propertySchemas: { name2: { type: 'string' } } },
    Zed: { subTypeOf: ['Person', 'Worker', 'Third'] },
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

    // R5-1: an Update that also retypes the record. A removed statement applies at every address of the OLD type, an inserted one at every address of the NEW type.
    const typeIri = (type) => `<${baseOf(space)}vocab/entity/${type}>`;
    const typeOf = async () => (await d.col(d.spaceCollection(space, 'entities')).findOne({ _id: 'e1' }))?.type;

    it(`R5-1 (${mode}): a retype that replaces the value at one address replaces it at both (Employee to Contractor, both name2 addresses)`, async () => {
      await seed();
      const a = await update(`DELETE { ${e} a ${typeIri('Employee')} . ${e} ${addr(space, 'Person')} "a" } INSERT { ${e} a ${typeIri('Contractor')} . ${e} ${addr(space, 'Person')} "b" } WHERE {}`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await typeOf(), 'Contractor');
      assert.equal(await nameOf(), 'b', 'the record does not hold the inserted value of name2');
    });

    it(`R5-1 (${mode}): a retype that removes the value at one address removes it at the other`, async () => {
      await seed();
      const a = await update(`DELETE { ${e} a ${typeIri('Employee')} . ${e} ${addr(space, 'Person')} "a" } INSERT { ${e} a ${typeIri('Contractor')} } WHERE {}`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await typeOf(), 'Contractor');
      assert.equal(await nameOf(), undefined, 'the value of name2 is still stored');
      assert.equal(a.body?.statements?.taken, 3, `every statement of the Update is taken once: ${JSON.stringify(a.body?.statements)}`);
    });

    it(`R5-1 (${mode}): a retype to a type with one address of name2 removes the old type's two and states the new one at its one`, async () => {
      await seed();
      const a = await update(`DELETE { ${e} a ${typeIri('Employee')} . ${e} ${addr(space, 'Worker')} "a" } INSERT { ${e} a ${typeIri('Clerk')} . ${e} ${addr(space, 'Person')} "b" } WHERE {}`);
      assert.equal(a.status, 200, said(a));
      assert.equal(await typeOf(), 'Clerk');
      assert.equal(await nameOf(), 'b', 'the record does not hold the inserted value of name2');
    });

    // R6-2: the type the record ends with is the one the translator decides (the schema's types first, then the address in code-unit order, the stored type
    // statements counted): an inserted type that does not win is not the record's, so what the Update inserts is not read at ITS addresses.
    it(`R6-2 (${mode}): a retype that does not take (Employee is kept, Zed is several types of one kind) states its value at no address of Zed`, async () => {
      await seed();
      const a = await update(`DELETE { ${e} ${addr(space, 'Person')} "a" } INSERT { ${e} a ${typeIri('Zed')} . ${e} ${addr(space, 'Third')} "b" } WHERE {}`);
      assert.equal(await typeOf(), 'Employee', `the record was retyped: ${said(a)}`);
      assert.notEqual(await nameOf(), 'b', `name2 was stored from a statement the Update's own report does not take: ${said(a)}`);
      if (mode === 'strict') {
        assert.notEqual(a.status, 200, `a strict space took an Update that names several types of one kind: ${said(a)}`);
        assert.equal(await nameOf(), 'a', 'a refused Update changed the record');
      } else assert.equal(a.status, 200, said(a));
    });

    // G1-3: the counts are of the statements the Update states; what it implies at the other addresses is not counted as a statement of its own.
    it(`G1-3 (${mode}): a removal counts as one statement taken, and a removal of a value the record does not hold takes nothing and changes nothing`, async () => {
      await seed();
      const gone = await update(`DELETE DATA { ${e} ${addr(space, 'Person')} "a" }`);
      assert.equal(gone.status, 200, said(gone));
      assert.deepEqual(gone.body?.statements, { removed: 1, inserted: 0, taken: 1, noops: 0, notTaken: 0 });
      await seed();
      const stale = await update(`DELETE DATA { ${e} ${addr(space, 'Person')} "zz" }`);
      assert.equal(stale.status, 200, said(stale));
      assert.equal(stale.body?.statements?.taken, 0, JSON.stringify(stale.body?.statements));
      assert.equal(await nameOf(), 'a', 'a removal of a value the record does not hold changed the record');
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
