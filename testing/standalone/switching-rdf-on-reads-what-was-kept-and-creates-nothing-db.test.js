/**
 * Switching RDF back on reads the declarations and edges the switch-off kept, creates nothing, and warns that what was written while off was
 * not checked against RDF's rules, pointing to the schema dry run (Q-1069, design Q3 A, Q4 (a)(y)).
 *
 * ## What it prevents
 *
 * - **A second copy.** The fixed definitions are merged where the schema is read, never stored, and no path writes a `sameAs` edge on a
 *   switch: after off then on the edges are the same documents (ids, counts, every field) and the stored meta holds no fixed definition.
 * - **A silent switch-on.** Records and edges written while off were checked without the fold or the identity rules; the answer says so in an
 *   `rdf_switched_on` row whose `dryRun` names the check that lists them (`POST /api/spaces/:id/validate-schema`, `schema_validate`,
 *   `against: 'current'`), on REST and MCP alike.
 * - **A warning on every first enable (Q4 y).** A space that declares no relation and stores no fixed edge gets no row.
 *
 * Run: node --test testing/standalone/switching-rdf-on-reads-what-was-kept-and-creates-nothing-db.test.js   (after the schema and server
 * builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-on-');
const skip = await mongoSkipReason();
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const PLAIN = Object.freeze({ entity: { Animal: {} } });
const DOORS = { 'space-patch': 'rest-on', 'mcp-schema-update': 'mcp-on' };
const EDGES = [['sameAs', 1], ['differentFrom', 2], ['knows', 3]];
const baseOf = (id) => `https://rdf.example.org/ld/${id}/`;

describe('switching RDF on reads what was kept and creates nothing', { skip }, () => {
  let inst, edgesOf, validation;
  before(async () => {
    await openTestMongo('rdf_switch_on');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        // Each space its own base: an instance with no public address takes no switch-on without one, and two spaces never share one.
        ...Object.values(DOORS).map(id => ({ id, label: id, folders: [], meta: { rdf: { enabled: true, base: baseOf(id) }, typeSchemas: structuredClone(RELATED) } })),
        { id: 'plain-on', label: 'plain', folders: [], meta: { rdf: { enabled: false, base: baseOf('plain-on') }, typeSchemas: structuredClone(PLAIN) } },
      ],
    });
    validation = await import('../../server/dist/spaces/schema-validation.js');
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesOf = (id) => col(spaceCollection(id, 'edges'));
    for (const id of Object.values(DOORS)) {
      await edgesOf(id).insertMany(EDGES.map(([label, n], i) => ({ _id: `e${i}-${n}`, from: `a${i}`, to: `b${i}`, label, updatedAt: '2026-11-01T00:00:00.000Z' })));
    }
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const stored = (id) => edgesOf(id).find({}).sort({ _id: 1 }).toArray();
  const rowOf = (out) => (out.body?.warnings ?? []).find(w => w?.code === 'rdf_switched_on');
  const ancestors = (id) => [...validation.typeClosureOf(validation.resolveMetaRefs(validation.getSpaceMeta(id))).ancestorsOf('entity', 'Cat')];

  for (const [door, id] of Object.entries(DOORS)) {
    it(`${door}: off then on, the closure is back, the edges are the same documents, and the answer points to the dry run`, async () => {
      const before_ = await stored(id);
      const off = await inst.doors[door](id, { rdf: { enabled: false } });
      assert.equal(off.status, 200, `${door} off: ${off.text.slice(0, 400)}`);
      assert.deepEqual(ancestors(id), [], 'the closure is read while RDF is off');
      const on = await inst.doors[door](id, { rdf: { enabled: true } });
      assert.equal(on.status, 200, `${door} on: ${on.text.slice(0, 400)}`);
      assert.deepEqual(ancestors(id), ['Animal'], 'the kept declaration is not read after switching on');
      assert.deepEqual(await stored(id), before_, 'the switch wrote to the edges collection');
      const held = inst.heldMeta(id);
      assert.equal(held.typeSchemas?.edge?.sameAs, undefined, 'the switch-on stored a fixed definition');
      assert.equal(held.typeSchemas?.edge?.differentFrom, undefined, 'the switch-on stored a fixed definition');
      const row = rowOf(on);
      assert.ok(row, `${door}: the switch-on answer carries no rdf_switched_on row: ${on.text.slice(0, 400)}`);
      assert.deepEqual(row.declarations, ['entity:Cat.subTypeOf']);
      assert.deepEqual(row.storedEdges, { sameAs: 1, differentFrom: 1 });
      assert.deepEqual(row.dryRun, { method: 'POST', path: `/api/spaces/${id}/validate-schema`, tool: 'schema_validate', body: { against: 'current' } });
      assert.match(row.message, /not checked/);
    });
  }

  it('Q4 y: a space that declares no relation and stores no fixed edge is switched on with no rdf_switched_on row', async () => {
    const on = await inst.doors['space-patch']('plain-on', { rdf: { enabled: true } });
    assert.equal(on.status, 200, on.text.slice(0, 400));
    assert.equal(inst.heldMeta('plain-on').rdf?.enabled, true);
    assert.equal(rowOf(on), undefined, `a plain space was warned: ${on.text.slice(0, 400)}`);
  });
});
