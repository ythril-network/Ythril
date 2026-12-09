/**
 * A space whose records the server accepted conforms to the shapes its own schema export writes, and a record that breaks a rule does not
 * (Q-751 faithfulness, design r4 §6, §8 [S7]): the records export (REST, each format) validated with the schema export (REST) by an
 * independent SHACL validator (`rdf-validate-shacl`, offline), found by the address the description graph names (`sh:shapesGraph`).
 *
 * Run: node --test testing/standalone/a-conforming-space-conforms-to-its-own-shapes-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import datasetFactory from '@rdfjs/dataset';
import SHACLValidator from 'rdf-validate-shacl';
import { DataFactory } from 'n3';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfExportDoors, rdfMeta, baseOf, parseRdf, reportGraphs } from './_rdf-export-doors.mjs';

const skip = await mongoSkipReason();
const SPACE = 'rdfconform';
const BIG = 5_000_000;
/*
 * The properties Person and its sub-type Employee share, each at one address outside the space's vocab. A property's address is scoped to the type
 * that states it (`Person#name2`, `Employee#name2`), so a sub-type's record satisfies its super-type's property shapes only where the two types
 * declare the property at one address: the subClassOf case below reads a record of Employee through the shape of Person. Employee states the two
 * properties with their type and address only, so the rules are Person's alone and the control without the hierarchy holds.
 */
const EMPLOYEE_PROPERTIES = {
  name2: { type: 'string', iri: 'https://rdf.example.org/shared/name2' },
  age: { type: 'number', iri: 'https://rdf.example.org/shared/age' },
};
const PERSON_PROPERTIES = {
  name2: { type: 'string', required: true, iri: 'https://rdf.example.org/shared/name2' },
  age: { type: 'number', minimum: 0, maximum: 150, iri: 'https://rdf.example.org/shared/age' },
};
const META = rdfMeta(SPACE, { typeSchemas: {
  entity: { Person: { propertySchemas: PERSON_PROPERTIES }, Employee: { subTypeOf: ['Person'], propertySchemas: EMPLOYEE_PROPERTIES } },
  edge: { knows: {} },
} });

describe('a conforming space conforms to its own shapes', { skip }, () => {
  let d, admin, vocab;
  before(async () => {
    d = await openRdfExportDoors({ suite: 'rdf_conform', spaces: [{ id: SPACE, meta: META }] });
    await d.seed(SPACE, 'entity', [
      { _id: 'p1', name: 'Ada', type: 'Person', properties: { name2: 'Ada L.', age: 36 } },
      { _id: 'p2', name: 'Bob', type: 'Person', properties: { name2: 'Bob', age: 150 } },
    ]);
    await d.seed(SPACE, 'edge', [{ _id: 'k1', from: 'p1', to: 'p2', label: 'knows' }]);
    admin = await d.mint('admin', {}, { admin: true });
    vocab = await import('../../server/dist/rdf/ythril-vocabulary.js');
  });
  after(async () => { await d?.close(); });

  const shapes = async () => {
    const s = await d.schemaRest(admin.key, SPACE, { format: 'turtle' });
    assert.equal(s.status, 200, s.text.slice(0, 300));
    return datasetFactory.dataset(await parseRdf('turtle', s.text));
  };
  const validate = async (format, edgeDetails) => {
    const r = await d.exportRest(admin.key, SPACE, { format, edgeDetails, maxChars: BIG });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    const quads = await parseRdf(format, r.text);
    const reports = reportGraphs(quads, vocab.YTHRIL_NS);
    // The member graphs read as one data graph: the shapes target classes, whichever graph a record sits in.
    const data = datasetFactory.dataset(quads.filter(q => !reports.has(q.graph.value)).map(q => DataFactory.quad(q.subject, q.predicate, q.object)));
    const validator = new SHACLValidator(await shapes());
    return validator.validate(data);
  };

  it('the records the server accepted conform, in every format the shapes can read', async () => {
    for (const [format, edgeDetails] of [['turtle', 'reification'], ['trig', 'reification'], ['nquads', 'reification'], ['jsonld', 'reification']]) {
      const report = await validate(format, edgeDetails);
      assert.equal(report.conforms, true, `${format}: ${JSON.stringify(report.results.map(x => [x.focusNode?.value, x.path?.value, x.message?.map(m => m.value)]))}`);
    }
  });

  it('the description graph names the shapes the schema export answers at its version', async () => {
    const r = await d.exportRest(admin.key, SPACE, { format: 'trig', maxChars: BIG });
    const quads = await parseRdf('trig', r.text);
    const named = quads.find(q => q.predicate.value === 'http://www.w3.org/ns/shacl#shapesGraph')?.object.value;
    const mcp = await d.schemaMcp(admin.key, { space: SPACE });
    assert.equal(named, mcp.structured.version, 'the shapes graph named is the schema export\'s version address');
    assert.ok(named.startsWith(`${baseOf(SPACE)}schema/`));
  });

  it('a record that breaks a rule does not conform', async () => {
    await d.seed(SPACE, 'entity', [{ _id: 'p3', name: 'Old', type: 'Person', properties: { age: 151 } }]);
    try {
      const report = await validate('turtle', 'reification');
      assert.equal(report.conforms, false);
      assert.ok(report.results.some(x => x.focusNode?.value === `${baseOf(SPACE)}entity/p3`));
    } finally {
      await d.col(d.spaceCollection(SPACE, 'entities')).deleteOne({ _id: 'p3' });
    }
  });

  /*
   * Q-751 with D-75 (bundle-277, Q-1099): a sub-type's record is held to its super-type's shape. The shapes target the super-type's class,
   * and a SHACL validator reaches a record of a sub-type through rdfs:subClassOf in the data graph (SHACL 1.0 §2.1.3.2), so the test's data
   * graph includes the schema export's rdfs:subClassOf triples, as a consumer validating the two exports together reads them.
   *
   * A pin on 05fb57eb7 (the export already writes rdfs:subClassOf for subTypeOf, and the validator does the rest): it states the Q-751 rule the
   * design extends and fails a build that drops or reshapes those triples, or that makes the shapes inherit so the triples stop mattering.
   */
  it('with the schema\'s rdfs:subClassOf triples, a sub-type\'s record conforms to its super-type\'s shape, and one that breaks it does not', async () => {
    const SUB_CLASS_OF = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';
    const s = await d.schemaRest(admin.key, SPACE, { format: 'turtle' });
    const subClassOf = (await parseRdf('turtle', s.text)).filter(q => q.predicate.value === SUB_CLASS_OF);
    assert.ok(subClassOf.some(q => q.subject.value.endsWith('/Employee') && q.object.value.endsWith('/Person')), 'the schema export states no rdfs:subClassOf from Employee to Person');
    const validateWithHierarchy = async (hierarchy = subClassOf) => {
      const r = await d.exportRest(admin.key, SPACE, { format: 'nquads', edgeDetails: 'reification', maxChars: BIG });
      assert.equal(r.status, 200, r.text.slice(0, 300));
      const quads = await parseRdf('nquads', r.text);
      const reports = reportGraphs(quads, vocab.YTHRIL_NS);
      const data = datasetFactory.dataset([...quads.filter(q => !reports.has(q.graph.value)), ...hierarchy].map(q => DataFactory.quad(q.subject, q.predicate, q.object)));
      return new SHACLValidator(await shapes()).validate(data);
    };
    await d.seed(SPACE, 'entity', [{ _id: 'e1', name: 'Eve', type: 'Employee', properties: { name2: 'Eve', age: 41 } }]);
    try {
      const good = await validateWithHierarchy();
      assert.equal(good.conforms, true, JSON.stringify(good.results.map(x => [x.focusNode?.value, x.path?.value])));
      await d.seed(SPACE, 'entity', [{ _id: 'e2', name: 'Old employee', type: 'Employee', properties: { age: 151 } }]);
      const bad = await validateWithHierarchy();
      assert.equal(bad.conforms, false, 'a sub-type\'s record that breaks its super-type\'s shape conforms');
      assert.ok(bad.results.some(x => x.focusNode?.value === `${baseOf(SPACE)}entity/e2`), 'the breaking record is not the one named');
      // The control: without the hierarchy the shapes never reach a sub-type's record, so the triples are what holds it to the shape (the case
      // could not fail for the hierarchy if the shapes reached it anyway).
      const without = await validateWithHierarchy([]);
      assert.equal(without.conforms, true, 'without rdfs:subClassOf the super-type\'s shape already holds the sub-type\'s record: the hierarchy triples prove nothing');
    } finally {
      await d.col(d.spaceCollection(SPACE, 'entities')).deleteMany({ _id: { $in: ['e1', 'e2'] } });
    }
  });
});
