/**
 * Removing a type that another type's relation names is refused on every door, in one answer (Q-770, slice 1 review F4).
 *
 * ## What it prevents
 *
 * `DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName` asked no schema refusal on a space in no network, on the ground that a
 * removal only removes declarations. It also removes the TARGET of every relation naming the type: `Cat.subTypeOf: ['Animal']` stays while
 * `Animal` is gone, a `missing` target stored. The MCP `schema_update` with `typeSchemasMode: 'replace'` and the networked path refused it
 * 422, so one removal was answered 204 and 422 by the door it came through.
 *
 * ## What holds
 *
 * - The REST DELETE and the MCP replace both answer 422, in the same sentence naming the type that declares the relation and the target
 *   that is gone, and the space keeps both types.
 * - A removal nothing names is stored (204), and a removal of the declaring type first, then its target, is stored: the order is the user's.
 * - A space with RDF off declares no relation (the switch-off refusal holds them out), so its removal is not held to them.
 *
 * Run: node --test testing/standalone/removing-a-type-is-refused-where-a-relation-names-it-db.test.js   (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-type-delete-');
const skip = await mongoSkipReason();
const SPACE = 'zoo';
const AUTH = { rights: { instanceAdmin: true, perSpace: {} } };
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
/** The sentence of the relation refusal: the declaring type, the field, the target that is gone. */
const MISSING = /entity "Cat" declares subTypeOf "Animal", which this space has no entity type of/;

describe('removing a type a relation names', { skip }, () => {
  let inst, spacesRouter, spacesTools;
  before(async () => {
    await openTestMongo('type_delete');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Zoo', folders: [], meta: { rdf: { enabled: true }, typeSchemas: structuredClone(RELATED) } },
        { id: 'plain', label: 'Plain', folders: [], meta: { typeSchemas: { entity: { Animal: {}, Cat: {} } } } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
    });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
    spacesTools = await import('../../server/dist/mcp/tools/spaces.js');
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });
  beforeEach(() => inst.reset());

  let tokens = 0;
  const restDelete = async (space, type) => {
    const { code, body } = await callRoute(spacesRouter, 'delete', '/:id/meta/typeSchemas/:knowledgeType/:typeName',
      { params: { id: space, knowledgeType: 'entity', typeName: type }, authToken: { ...AUTH, id: `type-delete-${++tokens}` } });
    // The sentence as the body says it, never its JSON spelling (which escapes the quotes the sentence holds).
    return { status: code, text: typeof body?.error === 'string' ? body.error : JSON.stringify(body ?? null) };
  };
  const mcpReplace = async (space, entity) => {
    const out = await spacesTools.schema_updateTool.handle({
      callSpace: space, callSpaces: [space], accessibleSpaceIds: [space], viewReads: new Map(), rights: AUTH.rights,
      args: { space, typeSchemas: { entity }, typeSchemasMode: 'replace' },
    });
    const text = (out.content ?? []).map(c => c.text ?? '').join('\n');
    const m = /Error \((\d{3})\)/.exec(text);
    return { status: m ? Number(m[1]) : (out.isError ? 500 : 200), text };
  };

  it('the REST delete and the MCP replace both refuse 422 in the one sentence, and the space keeps both types', async () => {
    const rest = await restDelete(SPACE, 'Animal');
    assert.equal(rest.status, 422, `the delete answered ${rest.status}: ${rest.text}`);
    assert.match(rest.text, MISSING);
    assert.deepEqual(inst.heldTypes(SPACE), RELATED, 'the delete stored a relation whose target is gone');
    const mcp = await mcpReplace(SPACE, { Cat: { subTypeOf: ['Animal'] } });
    assert.equal(mcp.status, 422, `the replace answered ${mcp.status}: ${mcp.text}`);
    assert.match(mcp.text, MISSING);
    assert.deepEqual(inst.heldTypes(SPACE), RELATED);
  });

  it('a removal nothing names is stored, and so is the declaring type first, then its target', async () => {
    inst.loader.getConfig().spaces.find(s => s.id === SPACE).meta.typeSchemas.entity.Bird = {};
    assert.equal((await restDelete(SPACE, 'Bird')).status, 204);
    assert.equal((await restDelete(SPACE, 'Cat')).status, 204);
    assert.equal((await restDelete(SPACE, 'Animal')).status, 204);
    assert.deepEqual(inst.heldTypes(SPACE), { entity: {} });
  });

  it('a space with RDF off holds no relation to a removal', async () => {
    assert.equal((await restDelete('plain', 'Animal')).status, 204);
  });
});
