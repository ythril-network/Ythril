/**
 * A relation names a type the way the SPACE names it (Q-770): a library group's `Cat subTypeOf Animal` applies into a space that holds another
 * group's `Animal`, and applying it alone is refused, naming the missing type and the group that would supply it.
 *
 * ## What it prevents
 *
 * A library entry has no space, so its targets cannot be judged when it is saved; they are judged where a space receives it. A group apply
 * that skipped the judgement would store a subtype of nothing, and a refusal that said only "missing" would leave the operator to find which
 * of the library's groups holds the parent. The supplier is looked up in the message builder, from the library the refusal reads, so every
 * door that judges a `$ref` says it: the group apply and a single `$ref` PUT alike.
 *
 * Run: node --test testing/standalone/a-library-group-supplies-a-subtypes-parent.test.js   (after the schema and server builds)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-library-subtype-');
const SPACE = 'zoo-space';
const AT = '2026-01-01T00:00:00.000Z';
const ANIMAL = Object.freeze({
  name: 'zoo-animal', knowledgeType: 'entity', typeName: 'Animal', schemaGroup: 'zoo',
  schema: { propertySchemas: { legs: { type: 'number' } } }, createdAt: AT, updatedAt: AT,
});
const CAT = Object.freeze({
  name: 'pets-cat', knowledgeType: 'entity', typeName: 'Cat', schemaGroup: 'pets',
  schema: { subTypeOf: ['Animal'] }, createdAt: AT, updatedAt: AT,
});
const ADMIN = { rights: { instanceAdmin: true, perSpace: {} } };

describe('a library group supplies a subtype\'s parent', () => {
  let inst, schemaLibraryRouter;
  before(async () => {
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Zoo', folders: [], meta: { rdf: { enabled: true }, typeSchemas: { entity: { Keeper: {} } } } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [ANIMAL, CAT],
    });
    ({ schemaLibraryRouter } = await import('../../server/dist/api/schema-library.js'));
  });
  after(() => inst?.close());
  beforeEach(() => inst.reset());

  const apply = (group) => callRoute(schemaLibraryRouter, 'post', '/groups/:group/apply', { params: { group }, body: { spaceId: SPACE }, authToken: ADMIN });

  it('pets applied alone is refused 422, naming Animal and the group zoo that supplies it, and nothing is stored', async () => {
    const before = inst.heldTypes(SPACE);
    const out = await apply('pets');
    assert.equal(out.code, 422, JSON.stringify(out.body));
    const text = JSON.stringify(out.body);
    assert.match(text, /\\"Cat\\"/);
    assert.match(text, /\\"Animal\\"/);
    assert.match(text, /library group \\"zoo\\" supplies/);
    assert.deepEqual(inst.heldTypes(SPACE), before, 'the refused apply stored something');
  });

  it('pets applied into a space that holds zoo\'s Animal is accepted, and both stand as references', async () => {
    const zoo = await apply('zoo');
    assert.equal(zoo.code, 200, JSON.stringify(zoo.body));
    const pets = await apply('pets');
    assert.equal(pets.code, 200, JSON.stringify(pets.body));
    const held = inst.heldTypes(SPACE).entity;
    assert.deepEqual(held.Animal, { $ref: 'library:zoo-animal' });
    assert.deepEqual(held.Cat, { $ref: 'library:pets-cat' });
  });

  it('a single $ref PUT of Cat says the same', async () => {
    const out = await inst.doors['put-single-type'](SPACE, { typeSchemas: { entity: { Cat: { $ref: 'library:pets-cat' } } } });
    assert.equal(out.status, 422, out.text);
    assert.match(out.text, /library group \\"zoo\\" supplies/);
  });

  it('the library entry itself is saved with its relation: its targets are the space\'s to judge', async () => {
    const out = await inst.library.post({ name: 'pets-kitten', knowledgeType: 'entity', typeName: 'Kitten', schemaGroup: 'pets', schema: { subTypeOf: ['Cat'] } });
    assert.equal(out.refused, false, out.text);
    assert.deepEqual(inst.heldEntry('pets-kitten').schema, { subTypeOf: ['Cat'] });
  });
});
