/**
 * A write or an arriving page that carries an edge with a start waits (503 `edge_identity_building`) while the space holds only the identity index of
 * before the start joined it (Q-879 review, sweep A finding L1; bundle-325 fix round).
 *
 * ## What it prevents
 *
 * A space built before Q-879 holds the five-field identity index (`edge_identity`), which refuses a second period of one triplet as a duplicate key
 * until the owed job has swapped it for the six-field one (`edge_identity_period`, `spaces/edge-identity-owed.ts`, a 60 s tick). On the write path that
 * duplicate key is a LOST RACE: re-planned, refused again and answered 409 `WriteConflict` "retry", which cannot succeed until the swap, so a
 * caller (and every sync peer) retried a write that could not land and was told it had met a concurrent writer. An arriving sync page was not held
 * at all: the page hold asked only for fork edges. The fork edge's own answer exists for exactly this: a space that cannot store the row yet answers
 * `503 edge_identity_building` with `retryable: true`, and a sender keeps the row and offers it again.
 *
 * ## What holds
 *
 * On a space that holds only the five-field index, with a periodless edge of a triplet stored:
 *
 * - a write of a second period of that triplet (an edge with a start) through the write door raises `EdgeIdentityBuilding` and the REST door answers
 *   503 with the code and `retryable: true`; nothing is written;
 * - the same on the push door (a single edge and a batch): 503 `edge_identity_building`, nothing stored, while an edge WITHOUT a start is served;
 * - after one tick of the owed job the same write and the same page land.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-with-a-start-waits-for-the-period-index-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();

const S = 'l1-old-index';
const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const ACME = 'dddddddd-0000-4000-8000-0000000ac3e0';
const IDENTITY_FIVE = ['from', 'to', 'label', 'fromKind', 'toKind'];
const Y = (year) => `${year}-01-01T00:00:00.000Z`;

let door, edges, owed, edgeIdFor, server, adminKey, callTool, ADMIN_CALLER;

before(async () => {
  if (skip) return;
  door = await openPushDoor({ suite: 'l1oldindex', spaces: [{ id: S, label: S, folders: [], completeLinkage: true, meta: { suppressEmbeddings: true } }] });
  edges = await import('../../server/dist/brain/edges.js');
  owed = await import('../../server/dist/spaces/edge-identity-owed.js');
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  adminKey = (await (await import('../../server/dist/auth/tokens.js')).createToken({ name: 'admin', admin: true })).plaintext;
  server = await listenApp();
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  const rights = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  ADMIN_CALLER = { rights, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
});
after(async () => { await server?.close(); await door?.close(); });

/** The state of a space built before Q-879: the five-field partial identity index and `{ from: 1 }`, no index with the start; one periodless edge. */
async function toOldIndexState() {
  await door.wipe(S);
  await door.setCounter(S, 10);
  await door.coll(S, 'entities').insertMany([build.entity(S, MIA, 3, { name: 'Mia', type: 'Person' }), build.entity(S, ACME, 3, { name: 'Acme', type: 'Company' })]);
  const c = door.coll(S, 'edges');
  for (const ix of await c.indexes()) if (ix.name !== '_id_' && ix.unique) await c.dropIndex(ix.name);
  await c.createIndex(Object.fromEntries(IDENTITY_FIVE.map(k => [k, 1])), { name: 'edge_identity', unique: true, partialFilterExpression: { forkOf: null } });
  await c.createIndex({ from: 1 });
  await c.insertOne(build.edge(S, edgeIdFor(MIA, ACME, 'works_at'), 4, { from: MIA, to: ACME, label: 'works_at' }));
}
const rest = async (body) => {
  const r = await fetch(`${server.url}/api/brain/spaces/${S}/edges`, { method: 'POST', headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed };
};
const upsert = (period) => edges.upsertEdge(S, MIA, ACME, 'works_at', undefined, undefined, undefined, undefined, undefined, undefined, undefined, period);
const count = () => door.coll(S, 'edges').countDocuments({ from: MIA, label: 'works_at' });

describe('an edge with a start waits for the identity index that holds it (L1)', { skip }, () => {
  it('a second period of a stored triplet raises EdgeIdentityBuilding on the write door and answers 503 `edge_identity_building` on REST, writing nothing', async () => {
    await toOldIndexState();
    await assert.rejects(upsert({ validFrom: '2024' }), (e) => e?.name === 'EdgeIdentityBuilding' && e.code === 'edge_identity_building',
      'the write was answered as a lost race (409 retry) that cannot succeed before the swap');
    const r = await rest({ from: MIA, to: ACME, label: 'works_at', validFrom: '2024' });
    assert.deepEqual([r.status, r.body?.code, r.body?.retryable], [503, 'edge_identity_building', true], JSON.stringify(r.body));
    const tool = await callTool({ name: 'save_edge', args: { space: S, from: MIA, to: ACME, label: 'works_at', validFrom: '2024' }, caller: ADMIN_CALLER });
    assert.deepEqual([tool.status, tool.result.isError, tool.result.structuredContent?.code, tool.result.structuredContent?.retryable], [503, true, 'edge_identity_building', true],
      `the tool door did not answer what REST answers: ${JSON.stringify(tool.result).slice(0, 300)}`);
    assert.equal(await count(), 1, 'a held write stored a row');
  });

  it('an arriving edge with a start is held on the push door (single and batch) while an edge without one is served', async () => {
    await toOldIndexState();
    const second = build.edge(S, edgeIdFor(MIA, ACME, 'works_at', undefined, undefined, Y(2024)), 6, { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2024) });
    for (const [what, send] of [
      ['single', () => door.push('/edges', second, { spaceId: S })],
      ['batch', () => door.push('/batch-upsert', { edges: [second] }, { spaceId: S })],
    ]) {
      const r = await send();
      assert.deepEqual([r.code, r.body?.code, r.body?.retryable], [503, 'edge_identity_building', true], `${what}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(await count(), 1, 'a held push stored a row');
    const bare = build.edge(S, edgeIdFor(MIA, ACME, 'knows'), 6, { from: MIA, to: ACME, label: 'knows' });
    const served = await door.push('/batch-upsert', { edges: [bare] }, { spaceId: S });
    assert.equal(served.code, 200, `an edge without a start was held: ${JSON.stringify(served.body)}`);
  });

  it('after one tick of the owed job the same write and the same page land', async () => {
    await toOldIndexState();
    await owed.runEdgeIdentityOwedTick();
    const written = await upsert({ validFrom: '2024' });
    assert.equal(written.validFrom, Y(2024));
    const page = build.edge(S, edgeIdFor(MIA, ACME, 'works_at', undefined, undefined, Y(2025)), 7, { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2025) });
    const r = await door.push('/batch-upsert', { edges: [page] }, { spaceId: S });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(await count(), 3, 'the periods were not all stored once the index was swapped');
  });
});
