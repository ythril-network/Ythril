/**
 * A token's last use records the address it came from: `lastUsedIp` beside `lastUsed` (bundle-33, Q-125).
 *
 * ## The defect
 *
 * `touchToken` stored only the date of a token's last use. An operator who saw a token used recently could not tell from where,
 * which is the first fact needed to tell a leaked token from a scheduled job.
 *
 * ## What is held, on the real application over loopback with a real bearer
 *
 * - A request with a token stores the request's address as `lastUsedIp`, read back on both doors: REST `GET /api/tokens` and
 *   MCP `list_tokens`.
 * - The address is Express's `req.ip`, so TRUST_PROXY decides whether a forwarded address is believed: with no proxy trusted (the
 *   default), an `X-Forwarded-For` header is not what is stored.
 * - A token never used carries no address on either door.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-token-records-the-address-of-its-last-use-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot } from './_round-open-fixtures.mjs';

const dir = tempInstance('ythril-q125-last-ip-');
const skip = await mongoSkipReason();

/** The loopback address `listenOnLoopback` binds, in either spelling Node may report it in. */
const LOOPBACK = /^(127\.0\.0\.1|::ffff:127\.0\.0\.1)$/;
const FORWARDED = '203.0.113.9';

describe('a token records the address of its last use (real app)', { skip }, () => {
  let server; let loader; let tokens; let adminKey;
  before(async () => {
    await openTestMongo('q125lastip');
    await boot(dir, { networks: [] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  const stored = (id) => loader.getConfig().tokens.find(t => t.id === id);
  async function rest() {
    const r = await fetch(`${server.url}/api/tokens`, { headers: { Authorization: `Bearer ${adminKey}` } });
    assert.equal(r.status, 200, `GET /api/tokens answered ${r.status}`);
    return (await r.json()).tokens;
  }
  async function mcp() {
    const r = await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tokens', arguments: {} } }),
    });
    const raw = await r.text();
    const data = raw.startsWith('event:') || raw.startsWith('data:') ? raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) ?? '{}' : raw;
    const out = JSON.parse(data);
    assert.equal(out.result?.isError, undefined, `list_tokens failed: ${raw.slice(0, 300)}`);
    return out.result.structuredContent.tokens;
  }
  /** Both doors' rows for token `id`, read REST, MCP, then REST again so the MCP row is compared with a stable value. */
  async function rowsOf(id) {
    const first = (await rest()).find(t => t.id === id);
    const viaMcp = (await mcp()).find(t => t.id === id);
    const again = (await rest()).find(t => t.id === id);
    assert.ok(first && viaMcp && again, 'a door does not list the token');
    assert.equal(again.lastUsedIp, first.lastUsedIp, 'the REST row changed between two reads around the MCP read');
    return { rest: first, mcp: viaMcp };
  }

  it('a request with a token stores the request\'s address, read back on REST and on MCP list_tokens', async () => {
    const { record, plaintext } = await tokens.createToken({ name: 'used' });
    // Poison: a value no request could produce, so a touch that does not write the field leaves it visible.
    stored(record.id).lastUsedIp = 'poison-999999';
    const me = await fetch(`${server.url}/api/tokens/me`, { headers: { Authorization: `Bearer ${plaintext}` } });
    assert.equal(me.status, 200, `the token did not authenticate: ${me.status}`);
    assert.match(String(stored(record.id).lastUsedIp), LOOPBACK, 'the use did not store the request\'s address as lastUsedIp');
    assert.ok(stored(record.id).lastUsed, 'the use did not store lastUsed beside it');
    const rows = await rowsOf(record.id);
    for (const [door, row] of Object.entries(rows)) {
      assert.match(String(row.lastUsedIp), LOOPBACK, `${door} does not return the address of the last use`);
    }
  });

  it('the address is req.ip: with no proxy trusted, a forwarded address is not what is stored', async () => {
    const { record, plaintext } = await tokens.createToken({ name: 'forwarded' });
    const me = await fetch(`${server.url}/api/tokens/me`, { headers: { Authorization: `Bearer ${plaintext}`, 'X-Forwarded-For': FORWARDED } });
    assert.equal(me.status, 200, `the token did not authenticate: ${me.status}`);
    const ip = stored(record.id).lastUsedIp;
    assert.notEqual(ip, FORWARDED, 'a raw X-Forwarded-For header was stored though no proxy is trusted');
    assert.match(String(ip), LOOPBACK, 'the socket address (req.ip with no proxy trusted) was not stored');
  });

  it('S5: only an instance administrator reads other tokens\' addresses; a space administrator reads its own and gets null for the rest', async () => {
    const AREAS = ['knowledge', 'files', 'schema', 'dataQuality'];
    const admin = Object.fromEntries(AREAS.map(a => [a, 'admin']));
    const sa = await tokens.createToken({
      name: 'space-admin',
      rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { notes: admin }, spaceAdmin: { floor: true, spaces: [] } },
    });
    const read1 = Object.fromEntries(AREAS.map(a => [a, 'read']));
    const other = await tokens.createToken({ name: 'someone-else', rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { notes: read1 } } });
    for (const key of [other.plaintext, sa.plaintext]) {
      assert.equal((await fetch(`${server.url}/api/tokens/me`, { headers: { Authorization: `Bearer ${key}` } })).status, 200);
    }
    const read = async (key) => (await (await fetch(`${server.url}/api/tokens`, { headers: { Authorization: `Bearer ${key}` } })).json()).tokens;
    const asAdmin = await read(adminKey);
    assert.match(String(asAdmin.find(t => t.id === other.record.id)?.lastUsedIp), LOOPBACK, 'control: the instance administrator does not read the address');
    const asSpaceAdmin = await read(sa.plaintext);
    assert.equal(asSpaceAdmin.find(t => t.id === other.record.id)?.lastUsedIp ?? null, null, 'a space administrator reads another token\'s address');
    assert.equal(asSpaceAdmin.find(t => t.name === 'admin')?.lastUsedIp ?? null, null, 'a space administrator reads the instance administrator\'s address');
    assert.match(String(asSpaceAdmin.find(t => t.id === sa.record.id)?.lastUsedIp), LOOPBACK, 'a space administrator does not read its own address');
    const edited = await fetch(`${server.url}/api/tokens/${other.record.id}`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${sa.plaintext}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'someone-else-renamed' }),
    });
    assert.equal(edited.status, 200, `control: the space administrator could not edit a token of its scope: ${edited.status}`);
    assert.equal((await edited.json()).token.lastUsedIp ?? null, null, 'the edit answer hands a space administrator another token\'s address');
  });

  it('a token never used carries no address on either door', async () => {
    const { record } = await tokens.createToken({ name: 'unused' });
    const rows = await rowsOf(record.id);
    for (const [door, row] of Object.entries(rows)) {
      assert.equal(row.lastUsed ?? null, null, `${door}: control, the token was used`);
      assert.equal(row.lastUsedIp ?? null, null, `${door} returns an address for a token never used`);
    }
  });
});
