/**
 * `GET /api/spaces/:id/entity-types/:type/stats` and MCP `entity_type_stats` answer one body, under one rule of rights (Q-1050, Q-1051,
 * bundle-429).
 *
 * ## The rules
 *
 *  1. **One body.** For one seeded type the REST route and the tool answer the same `{ spaceId, members: [...] }`, read REST, MCP,
 *     REST again so the MCP answer is compared with a stable value; the tool's text half is the structured half.
 *  2. **A knowledge read.** The body names records (id, name), so a token holding schema read and no knowledge read is refused on both
 *     doors (REST 403), naming the knowledge rung; a token holding knowledge read is answered.
 *  3. **An unknown space** is refused as `GET /api/brain/spaces/:id/stats` refuses it (status and body), and the tool as `space_stats`.
 *  4. **A personal view** is answered per member on both doors, never summed.
 *  5. **HEAD** answers the GET's status with no body, and runs no aggregation over the space (a HEAD builds no answer it never sends).
 *  6. **`type` is bounded:** 200 characters are answered, 201 are refused on both doors.
 *  7. **A peer-bound token** is refused on both doors (`403 peer_door`), whatever its matrix reads: it is a sync credential.
 *  8. **One audit operation:** the route and the tool both log `brain.entity_type_stats`, a read.
 *
 * ## How it is driven
 *
 * The real application over a loopback socket, real tokens, MCP over `POST /mcp` (`_view-doors.mjs`), the harness Mongo. The records
 * are saved through the REST save door, so their ids are the ones the server gave them.
 *
 * ## Seen red at 05fb57eb7
 *
 * No route and no tool exist: the route answers the app's catch-all 404 `Not found`, the tool `Unknown tool: entity_type_stats`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), npm run build:server, then
 *      node --test testing/standalone/the-type-stats-answer-alike-on-both-doors-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { isPeerDoorRefusal } from './_peer-door.mjs';

const skip = await mongoSkipReason();
const A = 'tsd-alpha';
const B = 'tsd-beta';
const TYPE = 'Gizmo';
/** A type only the HEAD case reads, so no earlier read of it can have been cached. */
const HEAD_TYPE = 'HeadGizmo';

let d, admin, schemaOnly, reader, owner;
const ids = { [A]: [], [B]: [] };
const fmt = (a) => `${a.status ?? ''} ${(a.text ?? '').slice(0, 300)}`;
const statsPath = (space, type) => `/api/spaces/${encodeURIComponent(space)}/entity-types/${encodeURIComponent(type)}/stats`;
const rest = (key, space, type = TYPE, method = 'GET') => d.rest(key, method, statsPath(space, type));
const mcp = (key, space, type = TYPE) => d.mcp(key, 'entity_type_stats', { space, type });
const mcpJson = (a) => { try { return JSON.parse(a.text); } catch { return null; } };

async function seed(space, name, type, properties, key = admin.key) {
  const a = await d.rest(key, 'POST', `/api/brain/spaces/${space}/entities`, { name, type, properties });
  assert.equal(a.status, 201, `seeding ${name} in ${space}: ${fmt(a)}`);
  return a.body._id;
}

describe('the type statistics answer alike on both doors (Q-1050, Q-1051)', { skip }, () => {
  before(async () => {
    d = await openViewDoors({ suite: 'q1051_type_stats_doors', spaces: [A, B] });
    admin = await d.mint('tsd-admin', {}, { admin: true });
    schemaOnly = await d.mint('tsd-schema-only', { [A]: d.row({ schema: 'read' }) });
    reader = await d.mint('tsd-reader', { [A]: d.row({ knowledge: 'read' }) });
    owner = await d.mint('tsd-owner', { [A]: d.row({ knowledge: 'read' }), [B]: d.row({ knowledge: 'read' }) });
    ids[A].push(await seed(A, 'gizmo-a1', TYPE, { colour: 'red', size: '' }));
    ids[A].push(await seed(A, 'gizmo-a2', TYPE, { colour: 'blue' }));
    ids[A].push(await seed(A, 'gizmo-a3', TYPE, { size: 'L' }));
    ids[B].push(await seed(B, 'gizmo-b1', TYPE, { colour: 'green' }));
    await seed(A, 'head-gizmo', HEAD_TYPE, { colour: 'grey' });
    // Saves a millisecond apart can share a timestamp, and a tie goes to the lower id: the dates are set a day apart, before any read.
    for (const space of [A, B]) {
      for (const [i, id] of ids[space].entries()) {
        const at = `2026-01-0${i + 1}T00:00:00.000Z`;
        await d.col(`${space}_entities`).updateOne({ _id: id }, { $set: { createdAt: at, updatedAt: at } });
      }
    }
  });
  after(async () => { await d?.close(); });

  it('REST and MCP answer the same body, read REST, MCP, REST', async () => {
    const first = await rest(admin.key, A);
    const tool = await mcp(admin.key, A);
    const again = await rest(admin.key, A);
    assert.equal(first.status, 200, `REST: ${fmt(first)}`);
    assert.equal(tool.isError, false, `MCP: ${fmt(tool)}`);
    assert.deepEqual(again.body, first.body, 'the REST answer moved between the two reads: the MCP read was compared with an unstable value');
    const m = first.body.members?.[0];
    assert.equal(first.body.spaceId, A);
    assert.equal(m?.spaceId, A, `members: ${JSON.stringify(first.body.members)}`);
    assert.equal(m.count, 3, `three ${TYPE} records were saved in ${A}: ${JSON.stringify(m)}`);
    assert.equal(m.lastChanged?.id, ids[A][2], 'the last saved record is the last changed');
    assert.deepEqual(Object.fromEntries(m.fields.map(f => [f.name, f.filled])), { colour: 2, size: 1 }, `fields: ${JSON.stringify(m.fields)}`);
    assert.deepEqual(tool.structured, first.body, 'MCP entity_type_stats answers another body than the REST route');
    assert.deepEqual(mcpJson(tool), tool.structured, 'the text half of the MCP answer differs from its structured half');
  });

  it('schema read without knowledge read is refused on both doors; knowledge read is answered', async () => {
    const restNo = await rest(schemaOnly.key, A);
    const mcpNo = await mcp(schemaOnly.key, A);
    assert.equal(restNo.status, 403, `REST answered a schema-only token: ${fmt(restNo)}`);
    assert.match(restNo.text, /knowledge/, `the REST refusal does not name the knowledge rung: ${fmt(restNo)}`);
    assert.equal(mcpNo.isError, true, `MCP answered a schema-only token: ${fmt(mcpNo)}`);
    assert.match(mcpNo.text, /knowledge/, `the MCP refusal does not name the knowledge rung: ${fmt(mcpNo)}`);
    assert.ok(!restNo.text.includes(ids[A][0]) && !mcpNo.text.includes(ids[A][0]), 'a refusal named a record');

    const restYes = await rest(reader.key, A);
    const mcpYes = await mcp(reader.key, A);
    assert.equal(restYes.status, 200, `REST refused a knowledge reader: ${fmt(restYes)}`);
    assert.equal(mcpYes.isError, false, `MCP refused a knowledge reader: ${fmt(mcpYes)}`);
  });

  it('an unknown space is refused as GET /api/brain/spaces/:id/stats refuses it, and the tool as space_stats', async () => {
    const lost = 'tsd-no-such-space';
    const ours = await rest(admin.key, lost);
    const theirs = await d.rest(admin.key, 'GET', `/api/brain/spaces/${lost}/stats`);
    assert.notEqual(theirs.status, 200, `the reference door answered an unknown space: ${fmt(theirs)}`);
    assert.deepEqual({ status: ours.status, body: ours.body }, { status: theirs.status, body: theirs.body },
      `the route refuses an unknown space unlike /stats: ${fmt(ours)} vs ${fmt(theirs)}`);
    const tool = await mcp(admin.key, lost);
    const ref = await d.mcp(admin.key, 'space_stats', { space: lost });
    assert.equal(ref.isError, true, `space_stats answered an unknown space: ${fmt(ref)}`);
    assert.deepEqual({ isError: tool.isError, text: tool.text }, { isError: ref.isError, text: ref.text },
      'entity_type_stats refuses an unknown space unlike space_stats');
  });

  it('a personal view is answered per member on both doors, never summed', async () => {
    const made = await d.rest(owner.key, 'POST', '/api/views', { name: 'tsd-team', members: [A, B] });
    assert.equal(made.status, 201, `POST /api/views: ${fmt(made)}`);
    const viaRest = await rest(owner.key, '@tsd-team');
    const viaMcp = await mcp(owner.key, '@tsd-team');
    assert.equal(viaRest.status, 200, `REST on a view: ${fmt(viaRest)}`);
    assert.equal(viaMcp.isError, false, `MCP on a view: ${fmt(viaMcp)}`);
    const perMember = (members) => (members ?? []).map(m => [m.spaceId, m.count]);
    assert.deepEqual(perMember(viaRest.body.members), [[A, 3], [B, 1]], `REST members: ${JSON.stringify(viaRest.body.members)}`);
    assert.deepEqual(perMember(viaMcp.structured?.members), perMember(viaRest.body.members), 'MCP answers the view otherwise than REST');
    assert.deepEqual(viaRest.body.members.map(m => m.newest?.id), [ids[A][2], ids[B][0]], 'each member names its own newest');
  });

  it('HEAD answers the GET\'s status with no body and runs no aggregation over the space', async () => {
    const req = createRequire(new URL('../../server/dist/app.js', import.meta.url));
    const { Collection } = req('mongodb');
    const walked = [];
    const original = Collection.prototype.aggregate;
    Collection.prototype.aggregate = function spied(...args) {
      if (String(this.collectionName).startsWith(`${A}_`)) walked.push(this.collectionName);
      return original.apply(this, args);
    };
    try {
      const head = await rest(admin.key, A, HEAD_TYPE, 'HEAD');
      assert.equal(head.status, 200, `HEAD: ${fmt(head)}`);
      assert.equal(head.text, '');
      assert.deepEqual(walked, [], 'a HEAD aggregated over the space to send nothing');
      const get = await rest(admin.key, A, HEAD_TYPE);
      assert.equal(get.status, head.status, `GET: ${fmt(get)}`);
      assert.ok(walked.length > 0, 'the control: the spy did not see the GET aggregate');
    } finally {
      Collection.prototype.aggregate = original;
    }
  });

  it('a peer-bound token is refused on both doors, though its matrix reads knowledge there', async () => {
    const peer = await d.mint('tsd-peer', { [A]: d.row({ knowledge: 'read' }) }, { peerInstanceId: 'tsd-peer-instance' });
    const viaRest = await rest(peer.key, A);
    assert.ok(isPeerDoorRefusal(viaRest), `REST answered a peer-bound token: ${fmt(viaRest)}`);
    const viaMcp = await mcp(peer.key, A);
    assert.equal(viaMcp.status, 403, `MCP answered a peer-bound token: ${fmt(viaMcp)}`);
    assert.ok(!viaRest.text.includes(ids[A][0]) && !viaMcp.text.includes(ids[A][0]), 'a peer refusal named a record');
  });

  it('the REST route and the tool log the one operation brain.entity_type_stats', async () => {
    const { ROUTE_RULES } = await import('../../server/dist/audit/middleware.js');
    const { MCP_TOOL_OPERATIONS } = await import('../../server/dist/mcp/audit-map.js');
    const url = statsPath(A, TYPE);
    // The first rule that matches is the one the audit middleware applies (the `GET /api/spaces` prefix rule sits below it).
    const rule = ROUTE_RULES.find(r => r.method === 'GET' && r.pattern.test(url));
    assert.deepEqual([rule?.operation, rule?.read, url.match(rule?.pattern)?.[rule?.spaceGroup]], ['brain.entity_type_stats', true, A],
      `the audit rule applied to GET ${url}: ${rule?.operation}`);
    assert.equal(MCP_TOOL_OPERATIONS.entity_type_stats, 'brain.entity_type_stats', 'the tool logs another operation than its route');
  });

  it('a type of 200 characters is answered; 201 are refused on both doors', async () => {
    const fits = 'x'.repeat(200);
    const tooLong = 'x'.repeat(201);
    const restFits = await rest(admin.key, A, fits);
    const mcpFits = await mcp(admin.key, A, fits);
    assert.equal(restFits.status, 200, `REST, 200 characters: ${fmt(restFits)}`);
    assert.equal(restFits.body.members?.[0]?.count, 0);
    assert.equal(mcpFits.isError, false, `MCP, 200 characters: ${fmt(mcpFits)}`);
    const restLong = await rest(admin.key, A, tooLong);
    const mcpLong = await mcp(admin.key, A, tooLong);
    assert.equal(restLong.status, 400, `REST, 201 characters: ${fmt(restLong)}`);
    assert.equal(mcpLong.isError, true, `MCP, 201 characters: ${fmt(mcpLong)}`);
    assert.match(mcpLong.text, /type/, `the MCP refusal does not name the type argument: ${fmt(mcpLong)}`);
    assert.doesNotMatch(mcpLong.text, /Unknown tool/, `the tool does not exist: ${fmt(mcpLong)}`);
  });
});
