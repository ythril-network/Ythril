/**
 * No request takes away the last administrator token the server still admits, and no door gives a library access token access.
 *
 * ## The rule
 *
 * An administrator row counts when a guard admits it: it has `instanceAdmin`, it has not expired, it is no library access token, it is bound to no
 * network peer, it is no connector's token and, while no second factor is set up, it asks for none (`mfa: 'required'`). A token that expires in
 * the future counts while it is live. `DELETE` and `PATCH` of a token, and `DELETE /api/mfa`, answer `409` when no row that counts would be left.
 * A server without one is repaired only from its host.
 *
 * A library access token reads the published library and nothing else, so `PATCH` refuses it what the mint refuses it: `instanceAdmin`, a floor, a
 * grant on a space and a space-admin grant.
 *
 * Run: `node --test testing/standalone/the-last-administrator-token-that-a-guard-admits-stays-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot } from './_round-open-fixtures.mjs';
import { keepEnv } from '../_shared/env-kept.mjs';
import { codeAtStep } from '../_shared/totp-codes.mjs';

const restoreEnv = keepEnv(['SKIP_AUTH_RATE_LIMIT', 'SKIP_GLOBAL_RATE_LIMIT']);
const dir = tempInstance('ythril-last-admin-');
const skip = await mongoSkipReason();

const SENTENCE = 'A schemaLibrary token cannot have admin or space access';
const PAST = '2020-01-01T00:00:00.000Z';
const rights = (over) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, spaceAdmin: { floor: false, spaces: [] }, ...over });
const READ_KNOWLEDGE = { knowledge: 'read', files: 'none', schema: 'none', dataQuality: 'none', networks: 'none' };

describe('the last administrator token that a guard admits stays (real app)', { skip }, () => {
  let server; let loader; let tokens; let totp;
  /** name → { id, key, record }: minted once, and put back into the settings before each case. */
  const made = {};

  before(async () => {
    process.env.SKIP_AUTH_RATE_LIMIT = 'true';
    process.env.SKIP_GLOBAL_RATE_LIMIT = 'true';
    await openTestMongo('lastadmin');
    await boot(dir, { networks: [], spaces: ['qa'] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    const admin = rights({ instanceAdmin: true });
    for (const [name, over] of Object.entries({
      admin: { rights: admin },
      second: { rights: admin },
      expired: { rights: admin, expiresAt: PAST },
      library: { rights: admin, schemaLibrary: true },
      peer: { rights: admin, peerInstanceId: 'aaaaaaaa-0000-4000-8000-0000000000a1' },
      plainLibrary: { rights: rights({}), schemaLibrary: true },
    })) {
      const t = await tokens.createToken({ name, ...over });
      made[name] = { id: t.record.id, key: t.plaintext };
    }
    for (const t of Object.values(made)) t.record = structuredClone(loader.getConfig().tokens.find(r => r.id === t.id));
    // What a connector approval and an edit leave in the settings, on a row of its own each: the mint takes neither field from a caller.
    for (const [name, over] of Object.entries({
      connector: { oauthClientId: 'a-connector' },
      asking: { mfa: 'required' },
      expiring: { expiresAt: '2999-01-01T00:00:00.000Z' },
    })) {
      const t = await tokens.createToken({ name, rights: admin });
      made[name] = { id: t.record.id, key: t.plaintext };
      made[name].record = { ...structuredClone(loader.getConfig().tokens.find(r => r.id === t.record.id)), ...over };
    }
    totp = await import('../../server/dist/auth/totp.js');
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
    restoreEnv();
  });

  /** The settings hold exactly these rows. */
  function holding(...names) {
    const config = loader.getConfig();
    config.tokens = names.map(n => structuredClone(made[n].record));
    loader.saveConfig(config);
  }
  const stored = (name) => structuredClone(loader.getConfig().tokens.find(t => t.id === made[name].id));
  async function call(method, path, body, by = 'admin', code) {
    const r = await fetch(`${server.url}${path}`, {
      method, headers: { Authorization: `Bearer ${made[by].key}`, 'Content-Type': 'application/json', ...(code ? { 'x-totp-code': code } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : {} };
  }
  /** What an edit can change of a row: not the last use, which the caller's own request stamps. */
  const edited = (name) => { const { name: label, rights: held, mfa } = stored(name); return { label, held, mfa }; };
  const revoke = (name) => call('DELETE', `/api/tokens/${made[name].id}`);
  const edit = (name, body) => call('PATCH', `/api/tokens/${made[name].id}`, body);

  beforeEach(() => { totp.disableMfa(); holding('admin'); });

  for (const body of [{ mfa: 'required' }, { name: 'renamed', mfa: 'required' }]) {
    it(`PATCH ${JSON.stringify(body)} on the only administrator while no second factor is set up: 409, nothing stored`, async () => {
      const before = edited('admin');
      const r = await edit('admin', body);
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.error, /[Ss]et up the second factor first/);
      assert.deepEqual(edited('admin'), before);
    });
  }

  it('turning the second factor off while every administrator row asks for one: 409, and the factor stays set up', async () => {
    holding('asking', 'connector');
    const { secret } = totp.enableMfa('Ythril', 'admin');
    const r = await call('DELETE', '/api/mfa', undefined, 'asking', codeAtStep(secret, 0));
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(totp.isMfaEnabled(), true, 'the factor was turned off');
  });

  it('control: the second factor is turned off when one usable administrator does not ask for it', async () => {
    holding('asking', 'second');
    const { secret } = totp.enableMfa('Ythril', 'admin');
    const r = await call('DELETE', '/api/mfa', undefined, 'asking', codeAtStep(secret, 0));
    assert.equal(r.status, 204, JSON.stringify(r.body));
    assert.equal(totp.isMfaEnabled(), false);
  });

  it('control: with a second factor set up, `required` is stored on the last administrator', async () => {
    const { secret } = totp.enableMfa('Ythril', 'admin');
    const r = await call('PATCH', `/api/tokens/${made.admin.id}`, { mfa: 'required' }, 'admin', codeAtStep(secret, 0));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(stored('admin').mfa, 'required');
  });

  it('control: with a second usable administrator, `required` is stored without a second factor', async () => {
    holding('admin', 'second');
    const r = await edit('second', { mfa: 'required' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(stored('second').mfa, 'required');
  });

  it("control: a connector's token is removed, and an administrator that expires in the future counts", async () => {
    holding('admin', 'connector');
    assert.equal((await revoke('connector')).status, 204);
    holding('admin', 'expiring');
    assert.equal((await revoke('admin')).status, 204);
  });

  for (const other of ['expired', 'library', 'peer', 'connector', 'asking']) {
    it(`DELETE of the only usable administrator, the other row being ${other}: 409, and the row stays`, async () => {
      holding('admin', other);
      const r = await revoke('admin');
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.ok(stored('admin'), 'the row was removed');
    });

    it(`PATCH taking instanceAdmin from the only usable administrator, the other row being ${other}: 409, nothing stored`, async () => {
      holding('admin', other);
      const before = edited('admin');
      const r = await edit('admin', { name: 'demoted', rights: rights({}) });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.deepEqual(edited('admin'), before);
    });
  }

  for (const [what, over] of Object.entries({
    'instanceAdmin': { instanceAdmin: true },
    'a floor': { floor: READ_KNOWLEDGE },
    'a perSpace grant': { perSpace: { qa: READ_KNOWLEDGE } },
    'a spaceAdmin grant': { spaceAdmin: { floor: false, spaces: ['qa'] } },
    'a spaceAdmin floor': { spaceAdmin: { floor: true, spaces: [] } },
  })) {
    it(`PATCH giving a library token ${what}: 400 with the sentence of the mint, nothing stored`, async () => {
      holding('admin', 'plainLibrary');
      const before = edited('plainLibrary');
      const r = await edit('plainLibrary', { rights: rights(over) });
      assert.deepEqual([r.status, r.body.error], [400, SENTENCE]);
      assert.deepEqual(edited('plainLibrary'), before);
    });

    it(`the mint of a library token with ${what}: 400 with the same sentence`, async () => {
      const r = await call('POST', '/api/tokens', { name: `lib ${what}`, schemaLibrary: true, rights: rights(over) });
      assert.deepEqual([r.status, r.body.error], [400, SENTENCE]);
    });
  }

  it('control: with a second usable administrator, instanceAdmin is taken from one and either is removed', async () => {
    holding('admin', 'second');
    assert.equal((await edit('second', { rights: rights({}) })).status, 200);
    holding('admin', 'second');
    assert.equal((await revoke('second')).status, 204);
    holding('admin', 'second');
    assert.equal((await revoke('admin')).status, 204);
  });

  it('control: a row that does not count is removed', async () => {
    for (const other of ['expired', 'library', 'peer']) {
      holding('admin', other);
      assert.equal((await revoke(other)).status, 204, other);
    }
  });

  it('control: the last administrator is renamed and regenerated', async () => {
    assert.equal((await edit('admin', { name: 'renamed' })).status, 200);
    assert.equal((await call('POST', `/api/tokens/${made.admin.id}/regenerate`)).status, 200);
  });

  it('a library token that stands with instanceAdmin in the settings is answered 403 on the token doors', async () => {
    holding('admin', 'library');
    const list = await call('GET', '/api/tokens', undefined, 'library');
    const patch = await call('PATCH', `/api/tokens/${made.admin.id}`, { name: 'x' }, 'library');
    const del = await call('DELETE', `/api/tokens/${made.admin.id}`, undefined, 'library');
    assert.deepEqual([list.status, patch.status, del.status], [403, 403, 403]);
  });
});
