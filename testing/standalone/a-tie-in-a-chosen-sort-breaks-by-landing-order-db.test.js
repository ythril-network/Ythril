/**
 * Records tied on a chosen sort field come back in landing order, on both doors (bundle-29, Q-104, the owner's answer U1).
 *
 * ## The rule
 *
 * A list sorted by a field (`sort=name`) orders the records holding the same value by landing order, the default order of every list:
 * `{ field, pos, _id }`, all in the requested direction. It was `{ field, _id }`, so a tie came back in id order, which says nothing
 * to a reader, and no index could serve both "sort by this field" and "this field = X, newest landing first". The documented order
 * (docs/integration-guide/04d-brain-ops-api.md, the result order) says the same.
 *
 * ## The fixture
 *
 * Three entities share one name; their landing positions run against their ids (`e-a` landed last, `e-b` first), so id order and
 * landing order disagree in both directions. A fourth, differently named entity sits after them in the sort, so the tie is inside the
 * page. Both doors answer for each direction: `POST /api/filter` and MCP `filter`, through the real application and a real token.
 *
 * ## Seen red
 *
 * On 6a666efc4 both doors answer the tie in id order: `e-c, e-b, e-a` descending, `e-a, e-b, e-c` ascending.
 *
 * Run: node --test testing/standalone/a-tie-in-a-chosen-sort-breaks-by-landing-order-db.test.js (a prior `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openViewDoors, rowsOf } from './_view-doors.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACE = 'b29ties';
const POS0 = 1_790_000_000_000_000;
let d, admin;

/** The tied three by landing position (`e-b` first, `e-c`, then `e-a` last), and one after them by name. */
const ENTITIES = [
  { _id: 'e-a', name: 'Tied', pos: POS0 + 3_000 },
  { _id: 'e-b', name: 'Tied', pos: POS0 + 1_000 },
  { _id: 'e-c', name: 'Tied', pos: POS0 + 2_000 },
  { _id: 'e-z', name: 'Zed', pos: POS0 + 500 },
];

const DOORS = {
  'REST POST /api/filter': async (args) => {
    const r = await d.rest(admin.key, 'POST', '/api/filter', args);
    assert.ok(r.status < 400, `REST refused: ${r.text.slice(0, 300)}`);
    return rowsOf(r).map(x => x._id);
  },
  'MCP filter': async (args) => {
    const r = await d.mcp(admin.key, 'filter', args);
    assert.ok(!r.isError, `MCP refused: ${r.text.slice(0, 300)}`);
    return rowsOf(r).map(x => x._id);
  },
};

describe('a tie in a chosen sort breaks by landing order (real application, both doors)', { skip }, () => {
  before(async () => {
    d = await openViewDoors({ suite: 'b29ties', spaces: [SPACE] });
    admin = await d.mint('b29-ties-admin', {}, { admin: true });
    await d.col(d.spaceCollection(SPACE, 'entities')).insertMany(ENTITIES.map((e, i) => ({
      ...e, spaceId: SPACE, type: 'person', tags: [], properties: {}, description: '', seq: i + 1,
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', author: { instanceId: 'b29', instanceLabel: 'b29' },
    })));
  });
  after(async () => { await d?.close(); });

  for (const [door, ask] of Object.entries(DOORS)) {
    it(`${door}: sort=name desc answers the tie newest landing first`, async () => {
      const ids = await ask({ space: SPACE, collection: 'entities', sort: 'name', dir: 'desc', limit: 10 });
      assert.deepEqual(ids, ['e-z', 'e-a', 'e-c', 'e-b'], 'the tied records are not in landing order, newest first');
    });
    it(`${door}: sort=name asc answers the tie oldest landing first`, async () => {
      const ids = await ask({ space: SPACE, collection: 'entities', sort: 'name', dir: 'asc', limit: 10 });
      assert.deepEqual(ids, ['e-b', 'e-c', 'e-a', 'e-z'], 'the tied records are not in landing order, oldest first');
    });
  }
});
