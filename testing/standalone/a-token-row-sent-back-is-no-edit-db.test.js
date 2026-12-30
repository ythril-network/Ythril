/**
 * What a token already holds is no edit when it is sent back: `PATCH /api/tokens/:id` judges only what differs from the stored record.
 *
 * ## The rule, on the real application over loopback with a real bearer
 *
 * A token row read from the list carries its `rights`, and its `mfa` and `rateLimitPerMinute` where it has them. Sent back with a new
 * name it is an edit of the name. So none of the rules about who may set those three is asked for a value that is the stored one:
 *
 * - `rights` that hold more than the caller could grant;
 * - an exemption from the second factor, without a live code;
 * - a quota above a ceiling that was lowered after the token got it.
 *
 * A changed value meets each of the rules as before, and changes nothing when it is refused. A body that carries nothing but a stored
 * value answers `200`.
 *
 * ## The name
 *
 * A token's name holds a character that shows, on the create and on the edit alike. The spaces around it are not kept.
 *
 * ## Seen red
 *
 * On a2e1de9cd the three rows are refused with 403, and a name of spaces is stored as an empty one.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-token-row-sent-back-is-no-edit-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot } from './_round-open-fixtures.mjs';
import { keepEnv } from '../_shared/env-kept.mjs';

const CEILING = 'YTHRIL_RATE_LIMIT_PER_MINUTE';
const restoreEnv = keepEnv(['SKIP_AUTH_RATE_LIMIT', 'SKIP_GLOBAL_RATE_LIMIT', CEILING]);
const dir = tempInstance('ythril-token-row-back-');
const skip = await mongoSkipReason();

describe('a token row sent back is no edit of what it holds (real app, second factor on)', { skip }, () => {
  let server; let loader; let tokens; let adminKey; let row;

  before(async () => {
    process.env.SKIP_AUTH_RATE_LIMIT = 'true';
    process.env.SKIP_GLOBAL_RATE_LIMIT = 'true';
    delete process.env[CEILING];
    await openTestMongo('tokenrowback');
    await boot(dir, { networks: [], spaces: ['qa'] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    row = (rung) => Object.fromEntries(SPACE_AREAS.map(a => [a, rung]));
    (await import('../../server/dist/auth/totp.js')).enableMfa('Ythril', 'row-back');
    // Exempt, so its calls pass the routes' second factor; granting an exemption still asks for a live code.
    adminKey = (await tokens.createToken({ name: 'admin', admin: true, mfa: 'exempt' })).plaintext;
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
    restoreEnv();
  });

  async function call(method, path, body, key = adminKey) {
    const r = await fetch(`${server.url}${path}`, {
      method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: await r.json() };
  }
  const rights = (over) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, spaceAdmin: { floor: false, spaces: [] }, ...over });
  const listed = async (id, key) => (await call('GET', '/api/tokens', undefined, key)).body.tokens.find(t => t.id === id);
  const stored = (id) => structuredClone(loader.getConfig().tokens.find(t => t.id === id));
  let serial = 0;
  const make = async (over) => (await tokens.createToken({ name: `t-${++serial}`, rights: rights({}), ...over })).record.id;

  /** Each value a caller may not set, by how a token came to hold it, who sends the row back, and a changed value that stays refused. */
  const HELD = [
    {
      what: 'rights in an area the administrator of its space does not hold',
      prepare: async () => {
        const manager = await tokens.createToken({ name: 'manager', rights: rights({ spaceAdmin: { floor: false, spaces: ['qa'] } }), mfa: 'exempt' });
        return { id: await make({ rights: rights({ perSpace: { qa: row('read') } }) }), key: manager.plaintext };
      },
      changed: () => ({ rights: rights({ perSpace: { qa: { ...row('read'), networks: 'write' } } }) }),
    },
    {
      what: 'an exemption from the second factor',
      prepare: async () => ({ id: await make({ mfa: 'exempt' }), key: adminKey }),
      other: async () => make({}),
      changed: () => ({ mfa: 'exempt' }),
    },
    {
      what: 'a quota above a ceiling that was lowered later',
      prepare: async () => {
        const id = await make({ rateLimitPerMinute: 900 });
        process.env[CEILING] = '600';
        return { id, key: adminKey };
      },
      changed: () => ({ rateLimitPerMinute: 901 }),
    },
  ];

  for (const { what, prepare, other, changed } of HELD) {
    it(`${what}: the row goes back with a new name, and a changed value is refused`, async () => {
      const { id, key } = await prepare();
      try {
        const was = stored(id);
        const read = await listed(id, key);
        assert.ok(read, 'fixture check: the caller does not see the token');
        const renamed = await call('PATCH', `/api/tokens/${id}`, { ...read, name: 'renamed' }, key);
        assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
        assert.deepEqual(stored(id), { ...was, name: 'renamed' }, 'more than the name changed');

        const target = other ? await other() : id;
        const before = stored(target);
        const refused = await call('PATCH', `/api/tokens/${target}`, { name: 'never', ...changed() }, key);
        assert.equal(refused.status, 403, `a changed value was taken: ${JSON.stringify(refused.body)}`);
        assert.deepEqual(stored(target), before, 'a refused edit was stored');
      } finally { delete process.env[CEILING]; }
    });
  }

  it('a body with nothing but a stored value answers 200 and changes nothing', async () => {
    const id = await make({ rights: rights({ perSpace: { qa: row('read') } }), mfa: 'exempt', rateLimitPerMinute: 900 });
    const was = stored(id);
    for (const field of ['rights', 'mfa', 'rateLimitPerMinute']) {
      const answer = await call('PATCH', `/api/tokens/${id}`, { [field]: was[field] });
      assert.equal(answer.status, 200, `${field}: ${JSON.stringify(answer.body)}`);
      assert.deepEqual(stored(id), was, `${field}: the record changed`);
    }
  });

  it('a name without a character that shows is refused on the create and on the edit, and the spaces around a name are not kept', async () => {
    const id = await make({});
    for (const [door, method, path] of [['create', 'POST', '/api/tokens'], ['edit', 'PATCH', `/api/tokens/${id}`]]) {
      const before = loader.getConfig().tokens.map(t => [t.id, t.name]);
      const blank = await call(method, path, { name: '   ' });
      assert.equal(blank.status, 400, `${door}: ${JSON.stringify(blank.body)}`);
      assert.match(String(blank.body.error), /name/, `${door} does not name the field`);
      assert.deepEqual(loader.getConfig().tokens.map(t => [t.id, t.name]), before, `${door}: a refused name was stored`);
      const kept = await call(method, path, { name: `  by ${door}  ` });
      assert.equal(kept.body.token?.name, `by ${door}`, JSON.stringify(kept.body));
    }
  });
});
