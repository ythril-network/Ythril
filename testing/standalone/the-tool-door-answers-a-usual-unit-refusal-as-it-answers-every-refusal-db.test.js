/**
 * `POST /api/schema_update` answers a refused schema write `422`, as the tool door answers EVERY refusal a tool returns as a result, and
 * the integration guide says so where it lists the refusal (bundle-388 drive, finding 10).
 *
 * ## What it settles
 *
 * The drive saw a changed usual unit answered `422` on `POST /api/schema_update` and `400` on `PATCH /api/spaces/:id` and in MCP's text
 * (`Error (400): ...`), and asked whether that was a mismatch. It is not: `callTool` answers `422` ("the call was well-formed and it was
 * refused", `docs/integration-guide/16-mcp.md`) for any `isError` result and a thrown `ToolRefusal`'s own status otherwise, whatever
 * status the tool's text names. The same call refused for a unit that is no UCUM code answers `422` on the door too, so the usual-unit
 * refusal is no exception to the door's rule; what was missing was the sentence in the guide, which a reader branching on the status
 * needs, and the `code`, which the door carries under `data` as it carries it in the REST body.
 *
 * Run: node --test testing/standalone/the-tool-door-answers-a-usual-unit-refusal-as-it-answers-every-refusal-db.test.js   (requires a prior build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { toolDoor } from './_file-act-doors.mjs';

const dir = tempInstanceDir('ythril-tool-door-422-');
const skip = await mongoSkipReason();
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const metaWith = (weight) => ({ typeSchemas: { entity: { Product: { propertySchemas: { weight } } } } });

describe('the tool door answers a refused schema write 422, and the guide says so', { skip }, () => {
  let inst, door;
  before(async () => {
    await openTestMongo('tool_door_422');
    inst = await bootSchemaInstance(dir, {
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, { id: 'marked', label: 'Marked', folders: [], meta: metaWith(kg) }],
    });
    door = await toolDoor('marked');
  });
  beforeEach(() => inst.reset());
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  it('a usual unit changed to one that does not compare: 400 on the REST PATCH and in the tool text, 422 on the tool door, the code in both bodies', async () => {
    const changed = metaWith({ ...kg, carries: { kind: 'quantity', unit: 'm' } });
    const patch = await inst.doors['space-patch']('marked', changed);
    assert.equal(patch.status, 400);
    assert.equal(patch.body.code, 'usual_unit_not_comparable');
    const res = await door.tool('schema_update', changed);
    assert.equal(res.code, 422, JSON.stringify(res.body).slice(0, 300));
    assert.equal(res.body.data?.code, 'usual_unit_not_comparable');
    assert.match(res.body.error, /^Error \(400\): the usual unit of Product\.weight cannot become m/);
  });

  it('a unit that is no UCUM code is a 422 on the tool door too: the usual-unit refusal is no exception to the door\'s rule', async () => {
    const res = await door.tool('schema_update', metaWith({ type: 'number', carries: { kind: 'quantity', unit: 'kilo' } }));
    assert.equal(res.code, 422, JSON.stringify(res.body).slice(0, 300));
  });

  it('the guide names the door\'s status where it lists the refusal', () => {
    const guide = fs.readFileSync(new URL('../../docs/integration-guide/06g-languages-and-quantities.md', import.meta.url), 'utf8');
    assert.match(guide, /`POST \/api\/schema_update`[^.]*`422`/, 'docs/integration-guide/06g must say that POST /api/schema_update answers these refusals 422');
  });
});
