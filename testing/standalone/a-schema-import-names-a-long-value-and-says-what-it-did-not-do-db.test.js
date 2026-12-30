/**
 * What the four doors that read a schema file answer about it: `POST /api/spaces/:id/schema-rdf`, MCP `import_schema_rdf`, and the data import with a
 * schema, `POST /api/brain/spaces/:spaceId/import/rdf` and MCP `import_rdf`.
 *
 * ## What it holds
 *
 * - No entry of an answer repeats a value of more than 2,000 characters: the entry names the field in `leftOut`, and `typeSchemas` holds the value whole.
 *   That goes for the taken statements and the changes of a dry run and of a build, for the proposal a networked refusal carries, and for the changes in
 *   the report of a data import. A short value is repeated as it is. The entries themselves are held to their form by
 *   `an-entry-of-a-schema-answer-repeats-no-long-text.test.js`.
 * - A long address is cut in the statements a refusal is about, and in what a data import inferred.
 * - A refusal says what was not done: the schema import built no schema, the data import imported nothing. That goes for a file that contradicts itself,
 *   for a type the space's rules refuse, and for a caller whose rights do not reach what the file states.
 *
 * Run: node --test testing/standalone/a-schema-import-names-a-long-value-and-says-what-it-did-not-do-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { baseOf, openRdfImportSchemaDoors, spaceWith } from './_rdf-import-schema-doors.mjs';

const skip = await mongoSkipReason();
const YTHRIL = 'https://w3id.org/ythril/ns#';
const NEW = { rest: 'srdflongnewr', mcp: 'srdflongnewm' };
const STORED = 'srdflongstored';
const NET = 'srdflongnet';
const WORDS = 'srdflongwords';

/** Sixty values of 200 characters: 12,000 characters of JSON and more, where an entry repeats 2,000. */
const valuesOf = (start) => Array.from({ length: 60 }, (_, n) => `${start}${n} ${'a'.repeat(200)}`);
const [OLD, LATER] = [valuesOf('old'), valuesOf('new')];
const LISTS = 30;
const PREFIXES = [
  '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .', '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .', '@prefix owl: <http://www.w3.org/2002/07/owl#> .',
  '@prefix sh: <http://www.w3.org/ns/shacl#> .', '@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .', `@prefix ythril: <${YTHRIL}> .`, '@prefix ex: <http://shapes.example/> .',
].join('\n');
const THING = 'ex:Thing a owl:Class . ex:ThingShape a sh:NodeShape ; sh:targetClass ex:Thing ; sh:property _:size . _:size sh:path ex:size .';
/** The enumeration of `values`, stated by {@link LISTS} lists that share every cell but the first: each statement sets the one field. */
const sharing = (values) => [
  PREFIXES, THING,
  ...Array.from({ length: LISTS }, (_, k) => `_:size sh:in _:head${k} . _:head${k} rdf:first "${values[0]}" ; rdf:rest _:cell1 .`),
  ...values.slice(1).map((value, n) => `_:cell${n + 1} rdf:first "${value}" ; rdf:rest ${n + 2 < values.length ? `_:cell${n + 2}` : 'rdf:nil'} .`), '',
].join('\n');
const RECORD = '<http://things.example/one> a ex:Thing ; rdfs:label "One" .\n';
const typesWith = (values) => ({ entity: { Thing: { iri: 'http://shapes.example/Thing', propertySchemas: { size: { iri: 'http://shapes.example/size', enum: values } } } } });

describe('what the doors that read a schema file answer about it (real routes, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d, admin, writer;
  before(async () => {
    d = await openRdfImportSchemaDoors({
      suite: 'schema_rdf_long_values',
      spaces: [...Object.values(NEW).map(id => spaceWith(id)), spaceWith(STORED, typesWith(OLD)), spaceWith(NET), spaceWith(WORDS)],
    });
    admin = await d.mint('schema-rdf-long-admin', {}, { admin: true });
    writer = await d.mint('schema-rdf-long-writer', { [WORDS]: d.row({ knowledge: 'write', schema: 'write' }) });
  });
  after(async () => { await d?.close(); });

  /** The enumeration's entries among `body.taken`: each names the field it leaves out, and the types hold the value whole. */
  function takenByName(body, values, what) {
    const entries = (body?.taken ?? []).filter(entry => entry.field === 'enum');
    assert.equal(entries.length, LISTS, `${what}: ${entries.length} entries of the enumeration`);
    for (const entry of entries) assert.deepEqual([entry.leftOut, 'value' in entry], [['value'], false], `${what}: an entry repeats ${JSON.stringify(entry).length} characters`);
    // The address of the property is short: it stands in its entry.
    assert.ok(body.taken.some(entry => entry.field === 'iri' && entry.value === 'http://shapes.example/size' && !('leftOut' in entry)), `${what}: a short value is not repeated`);
    assert.deepEqual(body.typeSchemas.entity.Thing.propertySchemas.size.enum, values, `${what}: the types do not hold the value whole`);
  }

  it('a dry run and a build answer the taken statements without a long value, on both doors of the schema import', async () => {
    for (const dryRun of [true, false]) {
      const answers = await d.both(admin.key, [NEW.rest, NEW.mcp], sharing(LATER), { mode: 'generate', dryRun });
      assert.equal(answers.rest.status, 200, answers.rest.text.slice(0, 300));
      for (const [door, a] of Object.entries(answers)) takenByName(a.body, LATER, `${door}, dryRun ${dryRun}`);
    }
    for (const id of Object.values(NEW)) assert.deepEqual(d.heldTypes(id).entity.Thing.propertySchemas.size.enum, LATER);
  });

  it('a change of a long value names both sides, on both doors of the schema import and in the report of the data import', async () => {
    const schema = await d.both(admin.key, STORED, sharing(LATER), { mode: 'update', dryRun: true });
    const data = await d.importBoth(admin.key, STORED, sharing(LATER) + RECORD, { schema: 'update', dryRun: true });
    for (const [door, changes] of [
      ['schema import, REST', schema.rest.body?.changes], ['schema import, MCP', schema.mcp.body?.changes],
      ['data import, REST', data.rest.body?.schema?.changes], ['data import, MCP', data.mcp.body?.schema?.changes],
    ]) {
      const change = changes?.find(c => c.field === 'enum');
      assert.equal(change?.change, 'change-field', `${door}: ${JSON.stringify([schema.rest, data.rest, data.mcp].map(a => a.text.slice(0, 200)))}`);
      assert.deepEqual([change.leftOut, 'from' in change, 'to' in change], [['from', 'to'], false, false], `${door}: the change repeats ${JSON.stringify(change).length} characters`);
    }
  });

  it('the proposal a networked space is refused with leaves them out too, on both doors of the schema import', async () => {
    await d.joinNetwork('srdflongnetwork', NET);
    const answers = await d.both(admin.key, NET, sharing(LATER), { mode: 'generate' });
    for (const [door, a] of Object.entries(answers)) {
      assert.equal(a.code, 'schema_rdf_networked', `${door}: ${a.text.slice(0, 300)}`);
      takenByName(a.body?.proposed, LATER, door);
    }
  });

  const LONG = `http://shapes.example/${'a'.repeat(400)}`;
  /** `text` is the start of {@link LONG}, and says that it was cut. */
  const isCut = (text, what) => { assert.match(String(text), /^http:\/\/shapes\.example\/a+…\(\+\d+ chars\)$/, `${what}: the address is not cut`); };

  it('a refusal cuts a long address in the statements it is about, on both doors of the schema import', async () => {
    const twice = `${PREFIXES}\n${THING}\nex:ThingShape sh:property <${LONG}> . <${LONG}> sh:path ex:colour ; sh:in ( "a" ) , ( "b" ) .\n`;
    const answers = await d.both(admin.key, WORDS, twice, { mode: 'expand', dryRun: true });
    for (const [door, a] of Object.entries(answers)) {
      assert.equal(a.code, 'schema_rdf_refused', `${door}: ${a.text.slice(0, 300)}`);
      const statements = a.body.reasons.flatMap(reason => reason.statements);
      assert.ok(statements.length > 0, `${door}: the refusal names no statement`);
      for (const { subject } of statements) isCut(subject, door);
    }
  });

  it('a data import cuts a long address in what it inferred, on both doors', async () => {
    const records = ['one', 'two'].map(name => `<http://things.example/${name}> a ex:Kind ; rdfs:label "${name}" ; <${LONG}> "x" , "y" .`);
    const answers = await d.importBoth(admin.key, WORDS, `${PREFIXES}\n${records.join('\n')}\n`, { schema: 'expand', from: ['data'], dryRun: true });
    for (const [door, a] of Object.entries(answers)) {
      const inferred = a.body?.schema?.inferred;
      assert.equal(inferred?.multiValued?.length, 1, `${door}: ${a.text.slice(0, 300)}`);
      isCut(inferred.multiValued[0].predicate, door);
      isCut(inferred.notInferred.find(entry => entry.why === 'multi-valued')?.iri, door);
    }
  });

  const REFUSED = {
    'a file that contradicts itself': { as: () => admin, code: 'schema_rdf_refused', says: '_:size sh:in ( "a" ) , ( "b" ) .' },
    'a type the space\'s rules refuse': {
      as: () => admin, code: 'schema_rdf_refused',
      says: `<${baseOf(WORDS)}vocab/entity/Kept> a owl:Class . ex:KeptShape a sh:NodeShape ; sh:targetClass <${baseOf(WORDS)}vocab/entity/Kept> ; ythril:unresolvedRef "library:no-such-entry" .`,
    },
    'a file whose rules need more rights than the caller has': {
      as: () => writer, code: 'schema_rdf_rung', says: 'ex:ThingShape ythril:rule [ ythril:ruleName "named" ; ythril:ruleExpression "size(self.name) > 0" ; ythril:ruleMessage "a name is needed" ] .',
    },
  };
  for (const [what, { as, code, says }] of Object.entries(REFUSED)) {
    it(`${what}: the schema import says that it built no schema, the data import that it imported nothing, on both doors of each`, async () => {
      const file = `${PREFIXES}\n${THING}\n${says}\n`;
      const schema = await d.both(as().key, WORDS, file, { mode: 'expand', dryRun: true });
      const data = await d.importBoth(as().key, WORDS, file + RECORD, { schema: 'expand', dryRun: true });
      for (const [door, a, said, not] of [
        ['schema import, REST', schema.rest, /no schema was built/, /nothing was imported/], ['schema import, MCP', schema.mcp, /no schema was built/, /nothing was imported/],
        ['data import, REST', data.rest, /nothing was imported/, /no schema was built/], ['data import, MCP', data.mcp, /nothing was imported/, /no schema was built/],
      ]) {
        assert.equal(a.code, code, `${door}: ${a.text.slice(0, 300)}`);
        assert.match(a.text, said, `${door} does not say what was not done: ${a.text.slice(0, 300)}`);
        assert.doesNotMatch(a.text, not, `${door} says it of the other import`);
      }
      assert.deepEqual(d.heldTypes(WORDS), {});
      assert.deepEqual(await d.records(WORDS, 'entities'), []);
    });
  }
});
