/**
 * Three languages and grams against kilograms, written through REST and through MCP and read back equal through both (Q-995, plan D-92),
 * and the companion-key door table names a real test for every door it covers.
 *
 * ## The scenario
 *
 * A type marks `label` (text in several languages) and `weight` (a quantity in kg). A record holding `label`, `label@de`, `label@fr`,
 * `label@ar--rtl`, `weight: 300` and `weight@unit: "g"` is saved through the REST create route and through `save_entity`, in a strict space
 * (where these keys used to be refused as undeclared), and read back through `filter` on both doors (the tool and its REST door): the
 * stored properties are exactly what was sent, and the two records agree.
 *
 * The B1 and B2 cases per door are in `a-companion-key-is-refused-alike-on-every-door-rest-db.test.js` and its `-mcp-` twin, and in
 * `a-companion-key-is-stored-in-canonical-case-on-every-door-db.test.js`, over the builders `_companion-key-door-table.mjs` names; here
 * every name in that table is held to a builder or a case that exists.
 *
 * Lives under `testing/standalone/` as a `-db` file, not the ticket's `testing/integration/` path: the door family it extends is in-process
 * with a harness database and three modes, which an integration stack test would make slower and container-bound (design U4).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/companion-keys-on-every-door-db.test.js   (needs a build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { spaceOf, BUILDERS, MARKED, openCompanionKeyDoors } from './_companion-key-doors.mjs';
import { DOORS } from './_companion-key-door-table.mjs';

const skip = await mongoSkipReason();
const SCENARIO = { label: 'Chair', 'label@de': 'Stuhl', 'label@fr': 'Chaise', 'label@ar--rtl': 'كرسي', weight: 300, 'weight@unit': 'g' };
/** The cases outside `BUILDERS` that the table may name: the two merge doors and the push (the canonical-case and refusal tests). */
const CASES = ['merge-rest', 'merge-mcp', 'push-entities'];

let d;
before(async () => { if (!skip) { d = await openCompanionKeyDoors({ suite: 'cmpkeyscenario' }); await d.fresh('strict'); } });
after(async () => { await d?.close(); });

/** The record with `_id === id` anywhere in an answer. */
function findRecord(value, id) {
  if (Array.isArray(value)) { for (const v of value) { const f = findRecord(v, id); if (f) return f; } return null; }
  if (value && typeof value === 'object') {
    if (value._id === id || value.id === id) return value;
    for (const v of Object.values(value)) { const f = findRecord(v, id); if (f) return f; }
  }
  return null;
}

describe('the scenario through REST and MCP', { skip }, () => {
  it('saved on both doors, read back equal on both', async () => {
    const space = spaceOf('strict');
    const rest = await d.rest('POST', `/api/brain/spaces/${space}/entities`, { name: 'Chair (REST)', type: MARKED.entity, description: 'scenario-rest', properties: SCENARIO });
    assert.ok(rest.status < 400, rest.text.slice(0, 300));
    const mcp = await d.mcp('save_entity', { space, name: 'Chair (MCP)', type: MARKED.entity, description: 'scenario-mcp', properties: SCENARIO, checkDuplicates: false });
    assert.equal(mcp.isError, false, mcp.text.slice(0, 300));
    const ids = [(await d.byMarker('strict', 'entity', 'scenario-rest'))[0]?._id, (await d.byMarker('strict', 'entity', 'scenario-mcp'))[0]?._id];
    assert.ok(ids[0] && ids[1], 'a scenario record was not stored');
    for (const id of ids) {
      const viaTool = await d.mcp('filter', { space, collection: 'entities', filter: { _id: id } });
      const viaRest = await d.rest('POST', '/api/filter', { space, collection: 'entities', filter: { _id: id } });
      const a = findRecord(viaTool.body, id) ?? findRecord(JSON.parse(viaTool.text || 'null'), id);
      const b = findRecord(viaRest.body, id);
      assert.ok(a && b, `not read back: ${viaTool.text.slice(0, 200)} / ${viaRest.text.slice(0, 200)}`);
      assert.deepEqual(a.properties, SCENARIO);
      assert.deepEqual(b.properties, SCENARIO);
    }
  });
});

describe('the door table names only builders and cases that exist', () => {
  it('every DOORS value is a builder or a named case', () => {
    const known = new Set([...Object.keys(BUILDERS), ...CASES]);
    assert.deepEqual(Object.entries(DOORS).filter(([, b]) => !known.has(b)).map(([l, b]) => `${l} -> ${b}`), []);
  });
});
