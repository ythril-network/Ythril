/**
 * A record of a sub-type writes the property it inherits at the address of the ancestor that declares it, and the same export imports back as
 * the same record (bundle-277 final review, H2; 06i "What a record of a subtype is held to").
 *
 * ## The rule
 *
 * - **Export.** `Employee subTypeOf Person`, `name2` and `age` declared by Person alone: an Employee record's statements for them are
 *   `Person#name2` and `Person#age`, the addresses Person's property shapes name, never `Employee#name2`.
 * - **Import.** The export read back (as another instance's: under a base no space here owns) lands the Employee record with its two properties
 *   and its type; the reverse reading finds the Employee type's own property at the ancestor's address, so the property is neither refused as
 *   `property-of-another-type` nor left out.
 *
 * ## Seen red
 *
 * Expected before the fix: the export writes `Employee#name2` and `Employee#age`, the first assertion names them, and a file that states
 * `Person#name2` for an Employee subject lands no property (reason `property-of-another-type`).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-subtype-record-exports-its-inherited-property-at-the-ancestors-address-and-imports-back-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { parseRdf } from './_rdf-export-doors.mjs';
import { exportText } from './_rdf-source-fixture.mjs';

const skip = await mongoSkipReason();
const SRC = 'subprop-src';
const DST = 'subprop-dst';
const FOREIGN_BASE = 'https://elsewhere.example.org/ld/subprop-src/';
const typeSchemas = { entity: {
  Person: { propertySchemas: { name2: { type: 'string', required: true }, age: { type: 'number', minimum: 0 } } },
  Employee: { subTypeOf: ['Person'] },
} };

let d, writer;

describe('a sub-type record exports its inherited property at the ancestor\'s address and imports back (real routes, real MongoDB)', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openRdfImportDoors({ suite: 'b277_subprop', spaces: [{ id: SRC, meta: rdfMeta(SRC, { typeSchemas }) }, { id: DST, meta: rdfMeta(DST, { typeSchemas }) }] });
    writer = await d.mint('subprop-writer', { [SRC]: d.row({ knowledge: 'write', schema: 'read' }), [DST]: d.row({ knowledge: 'write', schema: 'read' }) });
    await d.seed(SRC, 'entity', [
      { _id: 'p1', name: 'Ada', type: 'Person', properties: { name2: 'Ada L.', age: 36 } },
      { _id: 'e1', name: 'Eve', type: 'Employee', properties: { name2: 'Eve E.', age: 41 } },
    ]);
  });
  after(async () => { await d?.close(); });

  it('the export states an Employee record\'s inherited properties at Person\'s addresses', async () => {
    const quads = await parseRdf('nquads', await exportText(d, writer.key, SRC, 'nquads'));
    const subject = `${baseOf(SRC)}entity/e1`;
    const predicates = quads.filter(q => q.subject.value === subject).map(q => q.predicate.value);
    const vocab = `${baseOf(SRC)}vocab/entity/`;
    assert.ok(predicates.includes(`${vocab}Person#name2`), `no Person#name2 statement for the Employee record: ${JSON.stringify(predicates)}`);
    assert.ok(predicates.includes(`${vocab}Person#age`), `no Person#age statement for the Employee record: ${JSON.stringify(predicates)}`);
    assert.ok(!predicates.some(p => p.startsWith(`${vocab}Employee#`)), `the Employee record's property is at the sub-type's own address: ${JSON.stringify(predicates)}`);
  });

  it('the export imports back as the same Employee record with both properties', async () => {
    const text = (await exportText(d, writer.key, SRC, 'turtle')).replaceAll(baseOf(SRC), FOREIGN_BASE);
    const r = await d.importRest(writer.key, DST, text, { format: 'turtle', params: { sourceBase: FOREIGN_BASE } });
    assert.equal(r.status, 200, `${r.status} ${JSON.stringify(r.body?.report?.reasons ?? r.body?.reasons ?? []).slice(0, 1500)}`);
    const landed = (await d.records(DST, 'entities')).find(e => e.name === 'Eve');
    assert.ok(landed, 'the Employee record did not land');
    assert.equal(landed.type, 'Employee');
    assert.deepEqual(landed.properties, { name2: 'Eve E.', age: 41 }, 'the inherited properties did not land');
    const reasons = (r.body?.report?.reasons ?? []).map(x => x.code);
    assert.ok(!reasons.includes('property-of-another-type'), `the import read Person's property as another type's: ${JSON.stringify(reasons)}`);
  });

  it('a file that states Person\'s property address for an Employee subject lands the property on the Employee record', async () => {
    const vocab = `${FOREIGN_BASE}vocab/entity/`;
    const text = `<${FOREIGN_BASE}entity/x1> a <${vocab}Employee> ; <http://www.w3.org/2000/01/rdf-schema#label> "Xan" ; <${vocab}Person#name2> "Xan X." ; <${vocab}Person#age> 29 .`;
    const r = await d.importRest(writer.key, DST, text, { format: 'turtle', params: { sourceBase: FOREIGN_BASE } });
    const reasons = (r.body?.report?.reasons ?? []).map(x => x.code);
    assert.equal(r.status, 200, `${r.status} ${JSON.stringify(reasons)}`);
    assert.ok(!reasons.includes('property-of-another-type'), `Person's property was read as another type's: ${JSON.stringify(reasons)}`);
    const landed = (await d.records(DST, 'entities')).find(e => e.name === 'Xan');
    assert.equal(landed?.type, 'Employee');
    assert.deepEqual(landed?.properties, { name2: 'Xan X.', age: 29 }, 'the properties at the ancestor\'s addresses did not land on the sub-type\'s record');
  });
});
