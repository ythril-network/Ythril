/**
 * What a token may do is said once in every answer: by `rights`. The older `spaces`, `admin` and `readOnly` are in none.
 *
 * ## The rule, on the real application over loopback with a real bearer
 *
 * - No door that answers a token carries one of the three: the list, the create, the edit, `/me`, and MCP `list_tokens`. Asked for
 *   every shape of rights a token can have, because the three were computed from that shape.
 * - A token read from the list and sent back whole with a new name is an edit of the name, whatever the token reaches.
 * - A body that carries one of the three is refused by name on the create and on the edit alike, with the field of `rights` that
 *   replaces it, whatever its value; nothing is stored.
 *
 * ## Seen red
 *
 * On a7e903d59 the three REST answers carry all three fields, and a token with rows of its own that is sent back unchanged is refused
 * with 400, because the edit compared the sent `spaces` with a stored record that has none.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-token-answer-carries-rights-and-no-older-scope-field-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot } from './_round-open-fixtures.mjs';
import { keepEnv } from '../_shared/env-kept.mjs';

const restoreEnv = keepEnv(['SKIP_AUTH_RATE_LIMIT', 'SKIP_GLOBAL_RATE_LIMIT']);
const dir = tempInstance('ythril-token-answer-');
const skip = await mongoSkipReason();

/** Each older field, the `rights` field that replaces it, and values a caller may send. */
const OLDER = [
  ['spaces', /`rights\.(perSpace|floor)`/, [['qa'], [], null]],
  ['admin', /`rights\.instanceAdmin`/, [true, false]],
  ['readOnly', /`rights\.floor`/, [true, false]],
];

describe('a token answer carries rights and no older scope field (real app)', { skip }, () => {
  let server; let loader; let adminKey; let shapes;

  before(async () => {
    process.env.SKIP_AUTH_RATE_LIMIT = 'true';
    process.env.SKIP_GLOBAL_RATE_LIMIT = 'true';
    await openTestMongo('tokenanswer');
    await boot(dir, { networks: [], spaces: ['qa', 'work'] });
    loader = await import('../../server/dist/config/loader.js');
    const tokens = await import('../../server/dist/auth/tokens.js');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    server = await listenApp();

    const row = (rung) => Object.fromEntries(SPACE_AREAS.map(a => [a, rung]));
    const rights = (over) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, spaceAdmin: { floor: false, spaces: [] }, ...over });
    // Every way `rights` can reach: everything, a floor, rows, the administration of a space, and nothing.
    shapes = {
      'an instance administrator': { rights: rights({ instanceAdmin: true, floor: row('admin'), spaceAdmin: { floor: true, spaces: [] } }) },
      'a read floor': { rights: rights({ floor: row('read') }) },
      'rows in two spaces': { rights: rights({ perSpace: { qa: row('write'), work: row('read') } }) },
      'the administration of one space': { rights: rights({ spaceAdmin: { floor: false, spaces: ['qa'] } }) },
      'no space at all': { rights: rights({}) },
      'the schema library only': { schemaLibrary: true },
    };
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
    restoreEnv();
  });

  async function call(method, path, body, key = adminKey) {
    const r = await fetch(`${server.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    const data = text.startsWith('event:') || text.startsWith('data:') ? text.split('\n').find(l => l.startsWith('data:')).slice(5) : text;
    return { status: r.status, body: JSON.parse(data) };
  }
  let serial = 0;
  const mint = async (shape) => {
    const r = await call('POST', '/api/tokens', { name: `t-${++serial}`, ...shape });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const listed = async (id) => (await call('GET', '/api/tokens')).body.tokens.find(t => t.id === id);
  const stored = (id) => structuredClone(loader.getConfig().tokens.find(t => t.id === id));

  it('no door that answers a token carries one of the three, for any shape of rights', async () => {
    const found = [];
    for (const [shape, body] of Object.entries(shapes)) {
      const made = await mint(body);
      const id = made.token.id;
      const edited = await call('PATCH', `/api/tokens/${id}`, { name: `renamed-${serial}` });
      const tool = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tokens', arguments: {} } });
      const doors = {
        create: made.token,
        list: await listed(id),
        edit: edited.body.token,
        // The schema-library token may read no route but its own; its `/me` is not a token answer.
        ...(body.schemaLibrary ? {} : { me: (await call('GET', '/api/tokens/me', undefined, made.plaintext)).body }),
        'MCP list_tokens': tool.body.result?.structuredContent?.tokens.find(t => t.id === id),
      };
      for (const [door, token] of Object.entries(doors)) {
        assert.equal(token?.id, id, `${door} did not answer the token with ${shape}: ${JSON.stringify(token)}`);
        assert.ok(token.rights, `${door} answers the token with ${shape} without its rights`);
        for (const [field] of OLDER) if (Object.hasOwn(token, field)) found.push(`${door}: ${field} (${shape})`);
      }
    }
    assert.deepEqual(found, []);
  });

  it('a token read from the list and sent back with a new name is renamed, for any shape of rights', async () => {
    const refused = [];
    for (const [shape, body] of Object.entries(shapes)) {
      const { token } = await mint(body);
      const was = stored(token.id);
      const answer = await call('PATCH', `/api/tokens/${token.id}`, { ...await listed(token.id), name: 'renamed' });
      if (answer.status !== 200) { refused.push(`${shape}: ${answer.status} ${answer.body.error}`); continue; }
      assert.deepEqual(stored(token.id), { ...was, name: 'renamed' }, `the token with ${shape} changed in more than its name`);
    }
    assert.deepEqual(refused, []);
  });

  for (const [field, replacement, values] of OLDER) {
    it(`a body with \`${field}\` is refused on the create and on the edit, naming its replacement`, async () => {
      const { token } = await mint(shapes['rows in two spaces']);
      const before = structuredClone(loader.getConfig().tokens);
      for (const value of values) {
        for (const [door, answer] of [
          ['create', await call('POST', '/api/tokens', { name: 'never', [field]: value })],
          ['edit', await call('PATCH', `/api/tokens/${token.id}`, { name: 'never', [field]: value })],
        ]) {
          assert.equal(answer.status, 400, `${door}, ${field}: ${JSON.stringify(value)}: ${JSON.stringify(answer.body)}`);
          assert.match(String(answer.body.error), new RegExp(`\`${field}\``), `${door} does not name the field`);
          assert.match(String(answer.body.error), replacement, `${door} does not name what replaces it`);
          assert.deepEqual(answer.body.removed, [field], `${door} does not list the field`);
        }
      }
      const names = loader.getConfig().tokens.map(t => [t.id, t.name]);
      assert.deepEqual(names, before.map(t => [t.id, t.name]), 'a refused body was stored');
    });
  }
});
