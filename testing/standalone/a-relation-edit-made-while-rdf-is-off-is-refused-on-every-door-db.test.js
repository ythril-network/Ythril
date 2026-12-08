/**
 * A relation edited while RDF is already off is refused on PATCH and on MCP `schema_update`, and a reordered list is no change (Q-1069 review,
 * L1 and L2, on the doors).
 *
 * ## What it prevents
 *
 * - **A changed relation stored while off (L1).** `{typeSchemas:{entity:{Cat:{subTypeOf:['Animal','Pet']}}}}` over a space whose RDF is off
 *   answered 200 and stored the change, which RDF read as soon as it was switched on again. It is `422 type_relation_refused`, reason
 *   `rdf-off`, on each door that stores a type schema inline; an unchanged relation and a plain type are still accepted.
 * - **A reordered list refused as a change (L2).** The settings dialog sends the whole type map with the switch; the same names in another
 *   order are the same set, so the switch-off applies.
 * - An edge-label declaration edited while off: a new contradiction is refused, the space's other writes are not.
 *
 * Run: node --test testing/standalone/a-relation-edit-made-while-rdf-is-off-is-refused-on-every-door-db.test.js   (after the schema and
 * server builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-rdf-off-edit-');
const skip = await mongoSkipReason();
const ON = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const ZOO = Object.freeze({ entity: { Animal: {}, Pet: {}, Cat: { subTypeOf: ['Animal'] } }, edge: { knows: { transitive: true } } });
const DOORS = ['space-patch', 'mcp-schema-update'];
const SPACES = Object.fromEntries([...DOORS, 'reordered'].map(id => [id, { validationMode: 'strict', rdf: { enabled: false }, typeSchemas: ZOO }]));
SPACES.reordered = { validationMode: 'strict', rdf: ON, typeSchemas: { entity: { Animal: {}, Pet: {}, Cat: { subTypeOf: ['Animal', 'Pet'] } } } };
SPACES['mcp-reordered'] = structuredClone(SPACES.reordered);
// F1 (final review): a delete, a rename or an added name over a list stored while RDF is off, one space per case.
const F1_STORED = Object.freeze({ entity: { Animal: {}, Dog: {}, Bird: {}, Cat: { disjointWith: ['Dog', 'Bird'] } } });
const F1_CASES = ['delete', 'rename', 'add'];
const F1_DOORS = ['space-patch-replace', 'mcp-schema-update'];
for (const door of F1_DOORS) for (const c of F1_CASES) SPACES[`f1-${c}-${door}`] = { validationMode: 'strict', rdf: { enabled: false }, typeSchemas: F1_STORED };

describe('a relation edited while RDF is off is refused on every inline door', { skip }, () => {
  let inst;
  before(async () => {
    await openTestMongo('rdf_off_edit');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
    });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const causes = (out) => [...(out.body?.causes?.relations ?? []).map(r => `${r.kind}:${r.type}.${r.field} ${r.reason}`), ...(out.body?.causes?.labels ?? []).map(l => `edge:${l.label}.${l.field} ${l.reason}`)];

  it('the doors this holds on are the ones that store a type schema inline', () => {
    for (const door of DOORS) assert.ok(INLINE_DOORS.includes(door), `${door} is not an inline door`);
  });

  for (const door of DOORS) {
    it(`${door}: a changed list is refused rdf-off, and nothing is stored`, async () => {
      const out = await inst.doors[door](door, { typeSchemas: { entity: { Cat: { subTypeOf: ['Animal', 'Pet'] } } } });
      assert.equal(out.status, 422, out.text.slice(0, 400));
      assert.equal(out.body?.code, 'type_relation_refused', out.text.slice(0, 400));
      assert.deepEqual(causes(out), ['entity:Cat.subTypeOf rdf-off']);
      assert.deepEqual(inst.heldMeta(door).typeSchemas.entity.Cat, { subTypeOf: ['Animal'] }, 'the refused change was stored');
    });

    it(`${door}: an unchanged relation and a plain type are accepted`, async () => {
      const out = await inst.doors[door](door, { typeSchemas: { entity: { Cat: { subTypeOf: ['Animal'] }, Dog: {} } } });
      assert.equal(out.status, 200, out.text.slice(0, 400));
    });

    it(`${door}: a new contradiction in an edge-label declaration is refused, naming its label`, async () => {
      const out = await inst.doors[door](door, { typeSchemas: { edge: { likes: { inverseOf: 'likes' } } } });
      assert.equal(out.status, 422, out.text.slice(0, 400));
      assert.deepEqual(causes(out), ['edge:likes.inverseOf self']);
    });
  }

  it('REST PATCH, as the settings dialog sends it: a switch-off over the same names in another order is applied', async () => {
    const out = await inst.doors['space-patch']('reordered', { rdf: { enabled: false }, typeSchemas: { entity: { Animal: {}, Pet: {}, Cat: { subTypeOf: ['Pet', 'Animal'] } } } });
    assert.equal(out.status, 200, out.text.slice(0, 400));
    assert.equal(inst.heldMeta('reordered').rdf?.enabled, false);
  });

  it('MCP schema_update: a switch-off over the same names in another order is applied; a changed list is refused', async () => {
    const changed = await inst.doors['mcp-schema-update']('mcp-reordered', { rdf: { enabled: false }, typeSchemas: { entity: { Fish: {}, Cat: { subTypeOf: ['Animal', 'Pet', 'Fish'] } } } });
    assert.equal(changed.status, 422, changed.text.slice(0, 400));
    assert.deepEqual(causes(changed), ['entity:Cat.subTypeOf rdf-off']);
    const out = await inst.doors['mcp-schema-update']('mcp-reordered', { rdf: { enabled: false }, typeSchemas: { entity: { Cat: { subTypeOf: ['Pet', 'Animal'] } } } });
    assert.equal(out.status, 200, out.text.slice(0, 400));
    assert.equal(inst.heldMeta('mcp-reordered').rdf?.enabled, false);
  });

  // F1 (final review): the settings dialog follows a removal or a rename into the lists, and while RDF is off no control can undo that.
  // The whole map goes over REST and 'replace' over MCP, as the dialog and an agent send it.
  const F1_WRITES = {
    delete: { typeSchemas: { entity: { Animal: {}, Bird: {}, Cat: { disjointWith: ['Bird'] } } } },
    rename: { typeSchemas: { entity: { Animal: {}, Hound: {}, Bird: {}, Cat: { disjointWith: ['Hound', 'Bird'] } } } },
    add: { typeSchemas: { entity: { Animal: {}, Dog: {}, Bird: {}, Cat: { disjointWith: ['Dog', 'Bird', 'Animal'] } } } },
  };
  for (const door of F1_DOORS) {
    const send = (c) => inst.doors[door](`f1-${c}-${door}`, door === 'mcp-schema-update' ? { ...F1_WRITES[c], typeSchemasMode: 'replace' } : F1_WRITES[c]);
    it(`${door}: deleting a type a stored list names saves while RDF is off`, async () => {
      const out = await send('delete');
      assert.equal(out.status, 200, out.text.slice(0, 400));
      assert.deepEqual(inst.heldMeta(`f1-delete-${door}`).typeSchemas.entity.Cat, { disjointWith: ['Bird'] });
    });
    it(`${door}: renaming a type a stored list names saves while RDF is off`, async () => {
      const out = await send('rename');
      assert.equal(out.status, 200, out.text.slice(0, 400));
      assert.deepEqual(inst.heldMeta(`f1-rename-${door}`).typeSchemas.entity.Cat, { disjointWith: ['Bird', 'Hound'] });
    });
    it(`${door}: adding a type to a stored list is still refused rdf-off`, async () => {
      const out = await send('add');
      assert.equal(out.status, 422, out.text.slice(0, 400));
      assert.deepEqual(causes(out), ['entity:Cat.disjointWith rdf-off']);
    });
  }
});
