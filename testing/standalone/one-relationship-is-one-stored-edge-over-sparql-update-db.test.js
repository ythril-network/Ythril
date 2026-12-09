/**
 * A SPARQL Update reads a relationship under any of its spellings as the one stored edge (D-75, bundle-274 pre-ship finding R5).
 *
 * ## The rule
 *
 * `owns` declares `inverseOf: 'ownedBy'` and `marriedTo` is symmetric, so the statements `<Fluffy> ownedBy <Mia>` and `<Mia> owns <Fluffy>` state
 * ONE relationship, and so do `<Bob> marriedTo <Mia>` and `<Mia> marriedTo <Bob>`. The stored edge was found by the statement's own spelling, so
 * a statement in the other spelling met no stored edge: removing it was a silent no-op beside the same removal in the declared spelling, which is
 * refused with `edge-ends-change` (an edge's asserted triple is never removed by its statement: the edge is deleted by deleting its record).
 *
 * ## What holds
 *
 * `DELETE DATA` of the inverse-name statement and of the reversed symmetric statement is answered as the declared statement is (422
 * `sparql_update_refused`, reason `edge-ends-change`), and the stored edge stays. The declared statement is the pinned control.
 *
 * The RDF import's half is `one-relationship-is-one-stored-edge-over-rdf-import-db.test.js` (two harnesses cannot share a process).
 *
 * Seen red at 00eb5afa4: see the commit message of the test commit.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/one-relationship-is-one-stored-edge-over-sparql-update-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf } from './_sparql-doors.mjs';

const skip = await mongoSkipReason();
const SP = 'orsparql';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = { entity: { person: {}, pet: {}, cat: { subTypeOf: ['pet'] } }, edge: { owns: { inverseOf: 'ownedBy' }, marriedTo: { symmetric: true } } };
const at = (kind, id) => `${baseOf(SP)}${kind}/${id}`;
const vocab = (rest) => `${baseOf(SP)}vocab/${rest}`;
const entity = (id, name, type) => ({ _id: id, spaceId: SP, name, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, label) => ({ _id: id, spaceId: SP, from, to, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });

describe('a SPARQL Update meets a stored edge under every spelling of its relationship (R5)', { skip }, () => {
  let d, key;
  before(async () => {
    d = await openSparqlDoors({ suite: 'or-sparql', spaces: [{ id: SP, meta: rdfMeta(SP, { typeSchemas: SCHEMAS }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: SP }]);
    key = (await d.mint('or-sparql-admin', {}, { admin: true })).key;
  });
  after(async () => { await d?.close(); });

  const seed = async () => {
    await d.col(d.spaceCollection(SP, 'entities')).deleteMany({});
    await d.col(d.spaceCollection(SP, 'edges')).deleteMany({});
    await d.seed(SP, 'entity', [entity('mia', 'Mia', 'person'), entity('fluffy', 'Fluffy', 'pet'), entity('bob', 'Bob', 'person')]);
    await d.seed(SP, 'edge', [edgeDoc('k-owns', 'mia', 'fluffy', 'owns'), edgeDoc('k-wed', 'mia', 'bob', 'marriedTo')]);
  };
  const remove = (s, label, o) => d.sparqlUpdate('rest', key, SP, `DELETE DATA { <${at('entity', s)}> <${vocab(`edge/${label}`)}> <${at('entity', o)}> }`);

  for (const [name, subject, label, object] of [
    ['the declared statement (the pinned control)', 'mia', 'owns', 'fluffy'],
    ['the inverse-name statement', 'fluffy', 'ownedBy', 'mia'],
    ['the reversed symmetric statement', 'bob', 'marriedTo', 'mia'],
  ]) {
    it(`DELETE DATA of ${name} is refused as an edge's asserted triple, and the edge stays`, async () => {
      await seed();
      const a = await remove(subject, label, object);
      assert.equal(a.status, 422, `${a.door} ${a.status} ${a.code} ${(a.text ?? '').slice(0, 300)}`);
      assert.equal(a.code, 'sparql_update_refused');
      assert.ok((a.body?.reasons ?? []).some(r => r.code === 'edge-ends-change'), `no reason names the edge: ${(a.text ?? '').slice(0, 300)}`);
      assert.equal(await d.col(d.spaceCollection(SP, 'edges')).countDocuments({}), 2, 'an edge was removed');
    });
  }

  /*
   * S3, decided by reading: a removal reaches the record it NAMES, never the other rows of its relationship. A duplicate that reached the
   * owner's data stays (D-75), and a record is deleted by deleting its own address: the other row has an address and statements of its own, which
   * this Update did not remove. The spellings are for the statement that names no stored row of its own spelling (above).
   */
  it('S3: DELETE WHERE of the declared row\'s address, with the relationship also stored under the inverse name, deletes that row only', async () => {
    await seed();
    await d.seed(SP, 'edge', [edgeDoc('k-legacy', 'fluffy', 'mia', 'ownedBy')]);
    const a = await d.sparqlUpdate('rest', key, SP, `DELETE WHERE { <${at('edge', 'k-owns')}> ?p ?o }`);
    assert.equal(a.status, 200, `${a.door} ${a.status} ${a.code} ${(a.text ?? '').slice(0, 300)}`);
    const left = (await d.col(d.spaceCollection(SP, 'edges')).find({}).toArray()).map(e => e._id).sort();
    assert.deepEqual(left, ['k-legacy', 'k-wed'], 'the removal reached a row it did not name, or did not delete the one it did');
  });

  /*
   * Q-1099 (bundle-277, F7, F8): SPARQL Update under the query door's statements, defined because the Entailment Regimes leave it open.
   * An INSERT of a type statement that is already entailed (a cat is a pet) is a no-op; a DELETE of a type statement that exists only by
   * entailment is a no-op, as for a triple not in the graph; and a DELETE of a relation reaches every stored spelling of it, a legacy row
   * under the inverse name included, so the answer names both rows, not only the one stored in the statement's own spelling.
   * The fold of subject-changes.ts onto spellingsOf is held by the three spelling cases above (green before and after).
   */
  const typeOf = async (id) => (await d.col(d.spaceCollection(SP, 'entities')).findOne({ _id: id }))?.type;

  it('F7: an INSERT of an entailed type statement, and a DELETE of one, are no-ops that keep the record\'s own type', async () => {
    await seed();
    await d.seed(SP, 'entity', [entity('kit', 'Kit', 'cat')]);
    const before_ = await d.col(d.spaceCollection(SP, 'entities')).findOne({ _id: 'kit' });
    const insert = await d.sparqlUpdate('rest', key, SP, `INSERT DATA { <${at('entity', 'kit')}> a <${vocab('entity/pet')}> }`);
    assert.equal(insert.status, 200, `${insert.status} ${insert.code} ${(insert.text ?? '').slice(0, 300)}`);
    assert.equal(await typeOf('kit'), 'cat', 'INSERT DATA of an entailed type changed the record');
    const remove = await d.sparqlUpdate('rest', key, SP, `DELETE DATA { <${at('entity', 'kit')}> a <${vocab('entity/pet')}> }`);
    assert.equal(remove.status, 200, `${remove.status} ${remove.code} ${(remove.text ?? '').slice(0, 300)}`);
    const after_ = await d.col(d.spaceCollection(SP, 'entities')).findOne({ _id: 'kit' });
    assert.equal(after_?.type, 'cat', 'DELETE DATA of a type that holds only by entailment changed or removed the record');
    assert.equal(after_?.seq, before_?.seq, 'a no-op wrote the record');
  });

  // L12b: the retyped branch of the entailed-type rule (subject-changes.ts entailedTypeOf). An INSERT of a super-type is a no-op only while the change
  // set removes no type statement of the record: removing the stored type and stating its super-type in one Update is a retype, which lands.
  it('L12b: a DELETE of the stored type with an INSERT of its super-type in one Update retypes the record', async () => {
    await seed();
    await d.seed(SP, 'entity', [entity('kit', 'Kit', 'cat')]);
    const kit = `<${at('entity', 'kit')}>`;
    const retype = await d.sparqlUpdate('rest', key, SP, `DELETE { ${kit} a <${vocab('entity/cat')}> } INSERT { ${kit} a <${vocab('entity/pet')}> } WHERE { ${kit} a <${vocab('entity/cat')}> }`);
    assert.equal(retype.status, 200, `${retype.status} ${retype.code} ${(retype.text ?? '').slice(0, 300)}`);
    assert.equal(await typeOf('kit'), 'pet', 'a DELETE of the stored type with an INSERT of its super-type was taken as the no-op of an entailed type: the record is still its old type');
  });

  it('F8: a DELETE of the inverse-name statement, with the relationship stored under both spellings, reaches both stored rows', async () => {
    await seed();
    await d.seed(SP, 'edge', [edgeDoc('k-legacy', 'fluffy', 'mia', 'ownedBy')]);
    const a = await remove('fluffy', 'ownedBy', 'mia');
    assert.equal(a.status, 422, `${a.door} ${a.status} ${a.code} ${(a.text ?? '').slice(0, 300)}`);
    assert.ok((a.body?.reasons ?? []).some(r => r.code === 'edge-ends-change'), `no reason names the edge: ${(a.text ?? '').slice(0, 300)}`);
    for (const id of ['k-owns', 'k-legacy']) assert.ok((a.text ?? '').includes(id), `the answer does not name the stored row ${id}: ${(a.text ?? '').slice(0, 400)}`);
    // Q3 (the planner loads every stored spelling of the relationship, so the run finds both rows) and Q4 (the answer's reason renders them as `records`).
    const reason = (a.body?.reasons ?? []).find(r => r.code === 'edge-ends-change');
    assert.deepEqual([...(reason?.records ?? [])].sort(), ['k-legacy', 'k-owns'], `the reason does not list both stored rows of the relationship in \`records\`: ${JSON.stringify(reason)}`);
    assert.equal(await d.col(d.spaceCollection(SP, 'edges')).countDocuments({}), 3, 'an edge was removed');
  });
});
