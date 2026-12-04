/**
 * The count of stored `sameAs`/`differentFrom` edges a switch warning names never blocks the switch, and is told only to a caller who may read
 * records (Q-1069, design Q1 A).
 *
 * ## What it prevents
 *
 * - **A warning that blocks.** The count is the store's, so it can fail; bundle-275 refused or held the switch on a failed count. Now the
 *   switch applies, and the row says it could not count (`counted: false`, no `storedEdges`), so it never names a count nobody made.
 * - **A count told past the records area.** What a space stores is the records area's to read: a caller who may switch RDF (schema admin)
 *   but not read records gets the row without `storedEdges` (bundle-275's privacy rule, kept for the warning).
 *
 * The failing count is a real store failure: the edges collection is turned into a view whose read throws (`$divide` by zero).
 *
 * Run: node --test testing/standalone/the-switch-warning-counts-within-its-bound-and-never-blocks-db.test.js   (after the schema and server
 * builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { withCollectionAsView } from './_write-faults.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-count-');
const skip = await mongoSkipReason();
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const SPACES = ['failing', 'private'];
/** Schema admin, and nothing in the records area. */
const SCHEMA_ONLY = (id) => ({ perSpace: { [id]: { knowledge: 'none', files: 'none', schema: 'admin', dataQuality: 'none', networks: 'none' } } });

describe('the switch warning\'s count never blocks, and is told only to a caller who may read records', { skip }, () => {
  let inst, mongo, edgesName;
  before(async () => {
    await openTestMongo('rdf_switch_count');
    inst = await bootSchemaInstance(dir, {
      spaces: SPACES.map(id => ({ id, label: id, folders: [], meta: { rdf: { enabled: true }, typeSchemas: structuredClone(RELATED) } })),
    });
    mongo = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesName = (id) => spaceCollection(id, 'edges');
    await mongo.col(edgesName('private')).insertMany([{ _id: 'e1', from: 'a', to: 'b', label: 'sameAs' }]);
    await mongo.col('q1069_boom').insertOne({ _id: 'one', label: 'sameAs' });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const rowOf = (out) => (out.body?.warnings ?? []).find(w => w?.code === 'rdf_switched_off');

  it('a count the store cannot answer: the switch applies, and the row says it did not count', async () => {
    const db = mongo.getDb();
    const out = await withCollectionAsView(db, edgesName('failing'), 'q1069_boom',
      () => inst.doors['space-patch']('failing', { rdf: { enabled: false } }), { pipeline: [{ $addFields: { boom: { $divide: [1, 0] } } }] });
    assert.equal(out.status, 200, out.text.slice(0, 400));
    assert.equal(inst.heldMeta('failing').rdf?.enabled, false, 'a failed count kept RDF on');
    const row = rowOf(out);
    assert.ok(row, `no rdf_switched_off row: ${out.text.slice(0, 400)}`);
    assert.equal(row.counted, false, 'a count that failed is said as counted');
    assert.equal(row.storedEdges, undefined, 'a count that failed names a number');
    assert.deepEqual(row.declarations, ['entity:Cat.subTypeOf']);
  });

  it('a caller who may switch RDF but not read records: the row, without storedEdges', async () => {
    const out = await inst.doors['space-patch']('private', { rdf: { enabled: false } }, SCHEMA_ONLY('private'));
    assert.equal(out.status, 200, out.text.slice(0, 400));
    const row = rowOf(out);
    assert.ok(row, `no rdf_switched_off row: ${out.text.slice(0, 400)}`);
    assert.equal(row.storedEdges, undefined, `a caller who may not read records was told the stored edges: ${JSON.stringify(row)}`);
    assert.doesNotMatch(row.message, /sameAs edge|differentFrom edge/, 'the message names the stored edges');
  });
});
