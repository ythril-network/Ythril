/**
 * A reload of a `config.json` from before the rights matrix gives each of its tokens the rights a start derives, and the last administrator among
 * them cannot be revoked.
 *
 * ## The rule
 *
 * What a token may do is its `rights`. A token stored before 3.1 has none; it says what it may do in `admin`, `spaces` and `readOnly`, which nothing
 * reads but the derivation. So the derivation runs wherever the file is read:
 *
 * - every token without `rights` gets the same ones from a reload as from a start;
 * - a token that has `rights` keeps exactly them, whatever its older fields say;
 * - the reload writes nothing into the file for it;
 * - the guard that keeps the last administrator (`DELETE /api/tokens/:id`) reads `rights`, so it knows such a token for one.
 *
 * ## How it fails on the unchanged code
 *
 * After the reload the older tokens have no `rights`, and a signed-in administrator deletes the only administrator token: `204`, not `409`.
 *
 * Run: `node --test testing/standalone/a-reload-gives-older-tokens-the-rights-a-start-gives.test.js` (a prior `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-reload-rights-'));
const CONFIG_PATH = path.join(dir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;

const token = (id, over) => ({ id, name: id, hash: 'made-up-hash', prefix: `made-up-${id}`, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: null, ...over });
const NARROW = { instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, spaceAdmin: { floor: false, spaces: ['qa'] } };
const config = (tokens) => JSON.stringify({
  instanceId: 'reload-rights-test', instanceLabel: 'test', networks: [], tokens, spaces: ['general', 'qa'].map(id => ({ id, label: id, folders: [] })),
});
/** Every shape a token from before the matrix can have, and one that has `rights` beside older fields that say more. */
const OLDER = [
  token('administrator', { admin: true, spaces: null, readOnly: false }),
  token('writes-everywhere', { admin: false, readOnly: false }),
  token('reads-one-space', { spaces: ['qa'], readOnly: true }),
  token('reaches-nothing', { spaces: [], readOnly: false }),
  token('reads-the-library', { spaces: [], readOnly: true, schemaLibrary: true }),
];
const HAS_RIGHTS = token('has-rights', { admin: true, spaces: null, rights: NARROW });

describe('a reload gives older tokens the rights a start gives', () => {
  let loader; let tokensApi; let callRoute;
  const rights = () => Object.fromEntries(loader.getConfig().tokens.map(t => [t.id, t.rights]));
  const put = (text) => fs.writeFileSync(CONFIG_PATH, text, { mode: 0o600 });

  before(async () => {
    loader = await import('../../server/dist/config/loader.js');
    tokensApi = await import('../../server/dist/api/tokens.js');
    ({ callRoute } = await import('./_vote-round-instance.mjs'));
  });
  after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('the same rights for every shape of an older token, the rights it has for any other, and no word in the file', () => {
    const older = config([...OLDER, HAS_RIGHTS]);
    put(older);
    loader.loadConfig();
    const byAStart = structuredClone(rights());
    assert.equal(byAStart.administrator?.instanceAdmin, true, 'control: a start gives the administrator no rights');
    assert.deepEqual(OLDER.filter(t => !byAStart[t.id]).map(t => t.id), [], 'control: a start leaves a token without rights');

    put(config([]));
    loader.reloadConfig();
    assert.deepEqual(rights(), {});
    put(older);
    loader.reloadConfig();
    assert.deepEqual(rights(), byAStart);
    assert.deepEqual(rights()['has-rights'], NARROW, 'the older fields of a token changed the rights it has');
    assert.equal(fs.readFileSync(CONFIG_PATH, 'utf8'), older, 'the reload wrote the file');
  });

  it('after the reload the last administrator token is not revoked, and one that is not the last is', async () => {
    const signedIn = { id: 'oidc:alice', name: 'alice', source: 'oidc', rights: { ...NARROW, instanceAdmin: true, spaceAdmin: { floor: true, spaces: [] } } };
    const revoke = (id) => callRoute(tokensApi.tokensRouter, 'delete', '/:id', { params: { id }, authToken: signedIn });
    put(config([OLDER[0], token('second-administrator', { admin: true }), OLDER[2]]));
    loader.reloadConfig();

    assert.equal((await revoke('second-administrator')).code, 204, 'control: an administrator token beside another one is not revoked');
    const last = await revoke('administrator');
    assert.deepEqual([last.code, last.body?.error], [409, 'Cannot revoke the last admin token']);
    assert.deepEqual(loader.getConfig().tokens.map(t => t.id), ['administrator', 'reads-one-space']);
  });
});
