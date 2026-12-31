/**
 * A renewed secret is stored on the token it was made for.
 *
 * ## The rule
 *
 * Making a hash takes a moment, because bcrypt is slow on purpose. So `auth/tokens.ts` answers from the settings as they are after that moment,
 * and finds a token by its id, never by its place in the list:
 *
 *  1. `regenerateToken` stores the new hash and prefix on the token with the id it was asked for. A token that is gone is answered with
 *     `null`, and nothing is written.
 *
 * The settings file and the compiled server only, no database.
 *
 * Run: node --test testing/standalone/a-renewed-secret-is-stored-on-the-token-it-was-made-for.test.js  (a server build)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-renewed-'));
const CONFIG_PATH = path.join(dir, 'config.json');
// Read when the loader is imported, so it is set before.
process.env['CONFIG_PATH'] = CONFIG_PATH;

const IDS = ['first', 'renewed', 'behind'];
let loader, tokens;
/** Name -> a secret with its hash and prefix. Made once, because each hash takes a quarter of a second. */
const made = new Map();
const secretOf = (name) => made.get(name).secret;
/** A token's row as far as its secret goes: the token `id` with the secret of `name`. */
const row = (id, name = id) => ({ id, hash: made.get(name).hash, prefix: made.get(name).prefix });
/** The rows in the settings file, in its order. */
const onDisk = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).tokens.map(({ id, hash, prefix }) => ({ id, hash, prefix }));
/** The id of the token that `secret` opens, or null. */
const opens = async (secret) => (await tokens.findMatchingToken(secret))?.id ?? null;

before(async () => {
  loader = await import('../../server/dist/config/loader.js');
  tokens = await import('../../server/dist/auth/tokens.js');
  for (const name of IDS) {
    const secret = tokens.generateToken();
    made.set(name, { secret, hash: await tokens.hashToken(secret), prefix: secret.slice('ythril_'.length, 'ythril_'.length + 8) });
  }
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    instanceId: 'test-instance', instanceLabel: 'test', spaces: [], networks: [],
    tokens: IDS.map(id => ({
      ...row(id), name: id, createdAt: '2026-01-01T00:00:00.000Z', lastUsed: null, expiresAt: null,
      rights: { instanceAdmin: false, createSpaces: true, floor: null, perSpace: {} },
    })),
  }, null, 2), { mode: 0o600 });
  loader.loadConfig();
  tokens.clearTokenCache();
});

describe('a renewed secret is stored on the token it was made for', () => {
  it('control, the list stays as it is: the new secret opens the token, the old one opens nothing, and the other tokens keep theirs', async () => {
    const secret = await tokens.regenerateToken('renewed');
    assert.equal(await opens(secret), 'renewed');
    assert.equal(await opens(secretOf('renewed')), null, 'the old secret still opens the token');
    assert.deepEqual(onDisk().filter(t => t.id !== 'renewed'), [row('first'), row('behind')]);
  });

  it('the list is shorter afterwards: the new secret opens the token it was made for, and every other token keeps its own', async () => {
    const pending = tokens.regenerateToken('renewed');
    assert.equal(await tokens.revokeToken('first'), true, 'fixture: the first token was not there');
    const secret = await pending;
    assert.deepEqual(onDisk().filter(t => t.id !== 'renewed'), [row('behind')], 'another token does not have the secret it had');
    assert.equal(await opens(secret), 'renewed');
    assert.equal(await opens(secretOf('behind')), 'behind');
    assert.equal(await opens(secretOf('renewed')), null, 'the old secret still opens the token');
  });

  it('the token is gone afterwards: the answer is null, it does not come back, and every other token keeps its own', async () => {
    const pending = tokens.regenerateToken('renewed');
    assert.equal(await tokens.revokeToken('renewed'), true, 'fixture: the token was not there');
    assert.equal(await pending, null);
    assert.deepEqual(onDisk(), [row('first'), row('behind')]);
  });
});
