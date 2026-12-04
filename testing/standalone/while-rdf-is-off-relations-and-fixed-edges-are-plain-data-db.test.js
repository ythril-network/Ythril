/**
 * While RDF is off, the declarations a switch-off kept and the `sameAs`/`differentFrom` edges are plain data (Q-1069, design S3, S4, Q6).
 *
 * ## What it prevents
 *
 * - **The switch-off refusing its own kept declarations.** With RDF off every relation declaration is an `rdf-off` issue, so a switch-off
 *   judged "after" without "before" refused the write that keeps them (`type_relation_refused`). An `rdf-off` issue is held when the field's
 *   value is unchanged from before the write; a switch-off that also edits a declaration's targets is still refused.
 * - **A kept declaration read as RDF.** While off nothing folds: no ancestor, no inherited requirement.
 * - **A new declaration slipping in while off.** A new or changed relation is refused `type_relation_refused`, reason `rdf-off`, as before.
 * - **The fixed labels read as declared while off (Q6 A).** In a space with an edge allowlist a `sameAs` edge breaks it as any undeclared
 *   label does; in a space with none it is an ordinary edge.
 *
 * Run: node --test testing/standalone/while-rdf-is-off-relations-and-fixed-edges-are-plain-data-db.test.js   (after the schema and server
 * builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-rdf-off-plain-');
const skip = await mongoSkipReason();
const ZOO = Object.freeze({ entity: {
  Animal: { propertySchemas: { legs: { type: 'number', required: true } } },
  Pet: {},
  Cat: { subTypeOf: ['Animal'] },
} });
const SPACES = {
  plain: { validationMode: 'strict', rdf: { enabled: true }, typeSchemas: ZOO },
  edited: { validationMode: 'strict', rdf: { enabled: true }, typeSchemas: ZOO },
  allowlisted: { validationMode: 'strict', rdf: { enabled: true }, typeSchemas: { ...ZOO, edge: { knows: {} } } },
};

describe('while RDF is off, relations and fixed edges are plain data', { skip }, () => {
  let inst, validation;
  before(async () => {
    await openTestMongo('rdf_off_plain');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
    });
    validation = await import('../../server/dist/spaces/schema-validation.js');
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const effective = (id) => validation.resolveMetaRefs(validation.getSpaceMeta(id));
  const relationRefusal = (out) => (out.body?.causes?.relations ?? []).map(r => `${r.kind}:${r.type}.${r.field} ${r.reason}`);

  it('S3: a switch-off that keeps the declarations unchanged is applied', async () => {
    for (const id of ['plain', 'allowlisted']) {
      const out = await inst.doors['space-patch'](id, { rdf: { enabled: false } });
      assert.equal(out.status, 200, `${id}: ${out.text.slice(0, 400)}`);
      assert.equal(inst.heldMeta(id).rdf?.enabled, false);
      assert.deepEqual(inst.heldMeta(id).typeSchemas.entity, ZOO.entity, `${id}: the kept declarations changed`);
    }
  });

  it('S3: a switch-off that also edits a declaration\'s targets is refused type_relation_refused, reason rdf-off', async () => {
    const out = await inst.doors['space-patch']('edited', { rdf: { enabled: false }, typeSchemas: { entity: { Cat: { subTypeOf: ['Animal', 'Pet'] } } } });
    assert.equal(out.status, 422, out.text.slice(0, 400));
    assert.equal(out.body?.code, 'type_relation_refused', out.text.slice(0, 400));
    assert.deepEqual(relationRefusal(out), ['entity:Cat.subTypeOf rdf-off']);
    assert.equal(inst.heldMeta('edited').rdf?.enabled, true, 'the refused write switched RDF off');
  });

  it('while off: a new declaration is refused rdf-off, and a write that leaves the kept ones unchanged is not', async () => {
    const added = await inst.doors['space-patch']('plain', { typeSchemas: { entity: { Dog: { subTypeOf: ['Animal'] } } } });
    assert.equal(added.status, 422, added.text.slice(0, 400));
    assert.deepEqual(relationRefusal(added), ['entity:Dog.subTypeOf rdf-off']);
    const plainType = await inst.doors['space-patch']('plain', { typeSchemas: { entity: { Dog: {} } } });
    assert.equal(plainType.status, 200, plainType.text.slice(0, 400));
  });

  it('while off: nothing folds, so a Cat is not held to its ancestor\'s requirement', () => {
    const meta = effective('plain');
    assert.deepEqual([...validation.typeClosureOf(meta).ancestorsOf('entity', 'Cat')], [], 'the closure reads a relation while RDF is off');
    const rows = validation.validateEntity(meta, { _id: 'en-1', name: 'Tom', type: 'Cat', properties: {} });
    assert.deepEqual(rows.map(r => r.field).filter(f => f === 'properties.legs'), [], 'a Cat was held to Animal\'s legs while RDF is off');
  });

  it('Q6: a sameAs edge is an undeclared label where the space has an edge allowlist, and an ordinary edge where it has none', () => {
    const edge = { _id: 'ed-1', from: 'en-1', to: 'en-2', label: 'sameAs' };
    const listed = validation.validateEdge(effective('allowlisted'), edge).map(v => v.code);
    assert.ok(listed.includes('type_not_allowed'), `a sameAs edge passed an edge allowlist while RDF is off: ${JSON.stringify(listed)}`);
    assert.deepEqual(validation.validateEdge(effective('plain'), edge), [], 'a sameAs edge was judged where the space declares no edge label');
  });
});
