/**
 * `GET /api/conflicts` answers the total of the caller's unresolved conflicts beside the page, and `limit=0` answers the total alone
 * (bundle-29, Q-106, U3).
 *
 * ## The rule
 *
 * The shell's badge counted the conflicts by fetching the list (up to 2 000 views, each a join for a metadata conflict) and taking its
 * length, which is wrong once the list is truncated (500 per space, 2 000 in all). So the route answers `total`: every unresolved
 * conflict of the spaces the caller reads (the same guard as the list, `dataQuality` read), counted past the page; and `limit` (0 to
 * 2 000, the list's ceiling) sizes the page, `0` answering no rows and no views. A limit outside that range is the caller's error.
 * There is no MCP door listing conflicts, so REST is the one door this holds on.
 *
 * ## Seen red
 *
 * On 566582714 the route answers no `total` and ignores `limit`: `limit=0` still answers the full page.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-conflict-count-is-the-total-not-the-page-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const A = 'cfa';
const B = 'cfb';
const HIDDEN = 'cfh';
/** One more than the list's cap per space, so the total is read past the page. */
const IN_A = 501;
const IN_B = 3;
const IN_HIDDEN = 4;

let mongo, tmpDir, handler, ADMIN, readerOfAB;

async function get(query, rights = ADMIN) {
  const req = { method: 'GET', params: {}, query, body: {}, headers: {}, ip: '127.0.0.1', authToken: { id: 't', name: 'test', rights }, get: () => undefined };
  const res = { code: 200, body: undefined, headers: {}, headersSent: false,
    status(c) { this.code = c; return this; }, setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; }, end() { this.headersSent = true; return this; } };
  await handler(req, res);
  return res;
}

const conflict = (space, i) => ({
  _id: `${space}-c${i}`, spaceId: space, kind: 'copy', originalPath: `doc${i}.md`, conflictPath: `doc${i} (conflict).md`,
  peerInstanceId: 'peer', peerInstanceLabel: 'Peer', detectedAt: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
});

describe('the conflict count is the total, not the page', { skip }, () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-conflict-total-'));
    process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
    process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'cft', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [A, B, HIDDEN].map(id => ({ id, label: id, folders: [], completeLinkage: true })),
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo('conflict_total');
    (await import('../../server/dist/config/loader.js')).loadConfig();
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    const none = Object.fromEntries(SPACE_AREAS.map(a => [a, 'none']));
    readerOfAB = { instanceAdmin: false, createSpaces: false, floor: null,
      perSpace: { [A]: { ...none, dataQuality: 'read' }, [B]: { ...none, dataQuality: 'read' } } };
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    await mongo.col(spaceCollection(A, 'conflicts')).insertMany(Array.from({ length: IN_A }, (_, i) => conflict(A, i)));
    await mongo.col(spaceCollection(B, 'conflicts')).insertMany(Array.from({ length: IN_B }, (_, i) => conflict(B, i)));
    await mongo.col(spaceCollection(HIDDEN, 'conflicts')).insertMany(Array.from({ length: IN_HIDDEN }, (_, i) => conflict(HIDDEN, i)));
    const { conflictsRouter } = await import('../../server/dist/api/conflicts.js');
    const layer = conflictsRouter.stack.find(l => l.route?.path === '/' && l.route.methods['get']);
    assert.ok(layer, 'no GET / on the conflicts router — re-anchor this test');
    handler = layer.route.stack.at(-1).handle;
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('the page answers total past its own length, while it is truncated', async () => {
    const res = await get({});
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(res.body.truncated, true, 'the seed must overflow the page, or the case proves nothing');
    assert.ok(res.body.returned < IN_A + IN_B + IN_HIDDEN);
    assert.equal(res.body.total, IN_A + IN_B + IN_HIDDEN, `total ${res.body.total}: the count must be every unresolved conflict the caller reads`);
  });

  it('limit=0 answers the total with no rows', async () => {
    const res = await get({ limit: '0' });
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.conflicts, [], 'limit=0 answered rows');
    assert.equal(res.body.returned, 0);
    assert.equal(res.body.total, IN_A + IN_B + IN_HIDDEN);
  });

  it('a small limit pages the newest rows and still answers the whole total', async () => {
    const res = await get({ limit: '5' });
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(res.body.conflicts.length, 5);
    assert.equal(res.body.truncated, true);
    assert.equal(res.body.total, IN_A + IN_B + IN_HIDDEN);
  });

  it('the total counts only the spaces the caller reads, and one named space alone', async () => {
    assert.equal((await get({ limit: '0' }, readerOfAB)).body.total, IN_A + IN_B, 'a space the caller cannot read was counted');
    assert.equal((await get({ limit: '0', spaceId: B }, readerOfAB)).body.total, IN_B);
  });

  it('a limit outside 0..2000 is the caller\'s error', async () => {
    for (const limit of ['-1', '2001', 'many', '1.5']) {
      const res = await get({ limit });
      assert.equal(res.code, 400, `limit=${limit} answered ${res.code}`);
    }
  });
});
