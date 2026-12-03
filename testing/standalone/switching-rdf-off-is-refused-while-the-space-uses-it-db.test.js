/**
 * Switching a space's RDF off is refused while the space still uses it (Q-769, owner 2026-12-03): while a type declares `subTypeOf`,
 * `equivalentTo` or `disjointWith`, or while `sameAs` or `differentFrom` edges are stored. Both causes take one refusal shape that names each
 * and how to clear it: the declarations by type and field, the stored edges by count per label.
 *
 * ## What it prevents
 *
 * With RDF off the relations stop meaning anything and the fixed labels stop being declared, so a switch-off that went through would leave
 * declarations every later save refuses and edges an allowlisted space reports as undeclared. The edges are only known to the store, so the
 * count runs at the settings write (`writeSpaceMeta`), the one step every door that switches RDF reaches; the declarations are the save
 * refusal's (`typeSchemasRefusal`). A client shows the refusal as an expected answer, so its shape is asserted here, on both doors.
 *
 * Run: node --test testing/standalone/switching-rdf-off-is-refused-while-the-space-uses-it-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-off-');
const skip = await mongoSkipReason();
const SPACE = 'linked';
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const OFF = Object.freeze({ rdf: { enabled: false } });
const DOORS = ['space-patch', 'mcp-schema-update'];

describe('switching RDF off is refused while the space uses it', { skip }, () => {
  let inst, edges;
  before(async () => {
    await openTestMongo('rdf_switch_off');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Linked', folders: [], meta: { rdf: { enabled: true }, typeSchemas: structuredClone(RELATED) } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
    });
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edges = col(spaceCollection(SPACE, 'edges'));
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });
  beforeEach(async () => {
    inst.reset();
    await edges.deleteMany({});
  });

  const seedEdges = (rows) => edges.insertMany(rows.map(([label, n], i) => ({ _id: `e${i}-${n}`, from: `a${i}`, to: `b${i}`, label })));

  for (const door of DOORS) {
    it(`${door}: declarations and stored edges are both named in the one shape, and RDF stays on`, async () => {
      await seedEdges([['sameAs', 1], ['sameAs', 2], ['differentFrom', 3], ['knows', 4]]);
      const out = await inst.doors[door](SPACE, structuredClone(OFF));
      assert.equal(out.status, 422, `${door}: ${out.text}`);
      // REST's body and MCP's structured content carry the same shape: the code and each cause.
      assert.equal(out.body?.code, 'rdf_switch_off_refused', `${door}: ${out.text}`);
      assert.deepEqual(out.body?.causes, { declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 2, differentFrom: 1 } });
      assert.match(out.text, /entity:Cat\.subTypeOf/);
      assert.match(out.text, /2 sameAs edges/);
      assert.match(out.text, /1 differentFrom edge\b/);
      assert.equal(inst.heldMeta(SPACE).rdf?.enabled, true, `${door} switched RDF off`);
    });

    it(`${door}: stored edges alone refuse it, by count per label, with the declarations empty`, async () => {
      await inst.doors['put-schema'](SPACE, { typeSchemas: { entity: { Animal: {}, Cat: {} } } });
      await seedEdges([['differentFrom', 1], ['differentFrom', 2]]);
      const out = await inst.doors[door](SPACE, structuredClone(OFF));
      assert.equal(out.status, 422, `${door}: ${out.text}`);
      assert.match(out.text, /2 differentFrom edges/);
      assert.doesNotMatch(out.text, /subTypeOf/);
      assert.deepEqual(out.body?.causes, { declarations: [], storedEdges: { sameAs: 0, differentFrom: 2 } });
      assert.equal(inst.heldMeta(SPACE).rdf?.enabled, true);
    });
  }

  it('nothing left to clear: the switch-off is stored', async () => {
    const cleared = await inst.doors['put-schema'](SPACE, { typeSchemas: { entity: { Animal: {}, Cat: {} } } });
    assert.equal(cleared.refused, false, cleared.text);
    await seedEdges([['knows', 1]]);
    const out = await inst.doors['space-patch'](SPACE, structuredClone(OFF));
    assert.equal(out.refused, false, out.text);
    assert.equal(inst.heldMeta(SPACE).rdf?.enabled, false);
  });
});
