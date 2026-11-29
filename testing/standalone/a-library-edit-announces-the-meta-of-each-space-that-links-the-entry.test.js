/**
 * A schema-library edit starts the restamp of converted quantities (`_converted`, Q-992) in each space whose type is a `$ref` to the entry.
 *
 * ## What it prevents (bundle-388 review, finding 7)
 *
 * A library entry's schema is the type of every space that references it, so a PUT that adds the first usual unit to one of its properties
 * changes the marks those spaces run on. The follower of a stored meta write (`onSpaceMetaStored`: the restamp of converted values) is told
 * only by `updateSpace`, which a library edit never calls, so the spaces kept records with no converted value until the next boot. The
 * library doors now announce each linking space, and only those.
 *
 * Run: node --test testing/standalone/a-library-edit-announces-the-meta-of-each-space-that-links-the-entry.test.js   (requires a prior build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-library-announces-');
const AT = '2026-11-01T00:00:00.000Z';
const PLAIN = Object.freeze({ propertySchemas: { weight: { type: 'number' } } });
const MARKED = { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } } };
const entry = (name, schema) => ({ name, knowledgeType: 'entity', typeName: 'Product', schema: structuredClone(schema), createdAt: AT, updatedAt: AT });
const linking = (name) => ({ typeSchemas: { entity: { Product: { $ref: `library:${name}` } } } });

describe('a library edit announces the meta of each space that links the entry', () => {
  let inst;
  const told = [];
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: 'links', label: 'Links', folders: [], meta: linking('plain-product') },
        { id: 'other', label: 'Other', folders: [], meta: linking('other-product') },
      ],
      library: [entry('plain-product', PLAIN), entry('other-product', PLAIN)],
    });
    const { onSpaceMetaStored } = await import('../../server/dist/spaces/meta-stored-listeners.js');
    onSpaceMetaStored((spaceId) => told.push(spaceId));
  });
  beforeEach(() => { inst.reset(); told.length = 0; });
  after(() => inst?.close());

  it('a PUT that adds the first mark to a property tells the space that links the entry, and no other', async () => {
    const answer = await inst.library.put('plain-product', { knowledgeType: 'entity', typeName: 'Product', schema: structuredClone(MARKED) });
    assert.equal(answer.refused, false, answer.text.slice(0, 300));
    assert.deepEqual(told, ['links']);
  });

  it('a PATCH that adds the first mark tells the space that links the entry', async () => {
    const answer = await inst.library.patch('plain-product', { schema: structuredClone(MARKED) });
    assert.equal(answer.refused, false, answer.text.slice(0, 300));
    assert.deepEqual(told, ['links']);
  });

  it('an entry no space links tells no space', async () => {
    const answer = await inst.library.post({ name: 'unlinked', knowledgeType: 'entity', typeName: 'Gadget', schema: structuredClone(MARKED) });
    assert.equal(answer.refused, false, answer.text.slice(0, 300));
    assert.deepEqual(told, []);
  });
});
