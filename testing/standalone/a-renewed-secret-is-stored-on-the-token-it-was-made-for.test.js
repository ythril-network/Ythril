/**
 * A renewed secret is stored on the token it was made for, and a secret opens a token only while that token has it.
 *
 * ## The rule
 *
 * Making a hash and comparing one take a moment, because bcrypt is slow on purpose. So `auth/tokens.ts` answers from the settings as they are
 * after that moment, and finds a token by its id, never by its place in the list:
 *
 *  1. `regenerateToken` stores the new hash and prefix on the token with the id it was asked for. A token that is gone is answered with
 *     `null`, and nothing is written. When the settings cannot be written, the token keeps the secret it has.
 *  2. `findMatchingToken` opens a token only when the settings hold the hash that was compared. Otherwise nothing is opened, nothing is
 *     remembered for the next request, and the lookup prefix stays as it is. What it answers is the token as the settings hold it now.
 *     A secret that is remembered opens a token under the same condition. The settings can come from the file, which an operator can edit and
 *     which is read again in between, also where a lookup prefix is stored.
 *
 * The settings file and the compiled server only, no database.
 *
 * Run: node --test testing/standalone/a-renewed-secret-is-stored-on-the-token-it-was-made-for.test.js  (a server build)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-renewed-'));
const CONFIG_PATH = path.join(dir, 'config.json');
// Read when the loader is imported, so it is set before.
process.env['CONFIG_PATH'] = CONFIG_PATH;
const bcrypt = createRequire(new URL('../../server/package.json', import.meta.url))('bcrypt');

const IDS = ['first', 'renewed', 'behind'];
let loader, tokens;
/** Name -> a secret with its hash and prefix. Made once, because each hash takes a quarter of a second. */
const made = new Map();
const secretOf = (name) => made.get(name).secret;
/** A token's row as far as its secret goes: the token `id` with the secret of `name`. */
const row = (id, name = id) => ({ id, hash: made.get(name).hash, prefix: made.get(name).prefix });
/** The rows in the settings file, in its order. */
const onDisk = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).tokens.map(({ id, hash, prefix }) => ({ id, hash, prefix }));
/** Change the token `renewed` in the settings file, as an operator's edit does. */
const editFile = (change) => {
  const file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  change(file.tokens.find(t => t.id === 'renewed'));
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(file, null, 2), { mode: 0o600 });
};
/** The id of the token that `secret` opens, or null. */
const opens = async (secret) => (await tokens.findMatchingToken(secret))?.id ?? null;

before(async () => {
  loader = await import('../../server/dist/config/loader.js');
  tokens = await import('../../server/dist/auth/tokens.js');
  for (const name of [...IDS, 'later']) {
    const secret = tokens.generateToken();
    made.set(name, { secret, hash: await tokens.hashToken(secret), prefix: secret.replace(/^ythril_/, '').slice(0, 8) });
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

  it('the settings cannot be written: the renewal fails, and the token keeps the secret it has, after the next write too', async () => {
    // A write of the settings begins under this name.
    const inTheWay = `${CONFIG_PATH}.tmp`;
    fs.mkdirSync(inTheWay);
    try {
      await assert.rejects(tokens.regenerateToken('renewed'), { code: 'EISDIR' });
    } finally { fs.rmdirSync(inTheWay); }
    assert.equal(await opens(secretOf('renewed')), 'renewed', 'the token lost the secret it had');
    loader.saveConfig(loader.getConfig());
    assert.deepEqual(onDisk(), IDS.map(id => row(id)));
  });
});

describe('a secret opens a token only while that token has it', () => {
  it('control, nothing changes: the secret opens the token, and the next request with it compares nothing again', async (t) => {
    assert.equal(await opens(secretOf('renewed')), 'renewed');
    const compared = t.mock.method(bcrypt, 'compare');
    assert.equal(await opens(secretOf('renewed')), 'renewed');
    assert.equal(compared.mock.callCount(), 0, 'the secret was compared again although nothing changed');
    assert.equal(await opens(secretOf('behind')), 'behind');
    assert.equal(compared.mock.callCount(), 1, 'fixture: a secret seen for the first time was not counted');
  });

  it('the token has another secret afterwards: the earlier one opens nothing and is not remembered, and the later one opens the token', async () => {
    const pending = opens(secretOf('renewed'));
    // What a renewal stores.
    const cfg = loader.getConfig();
    Object.assign(cfg.tokens.find(t => t.id === 'renewed'), row('renewed', 'later'));
    loader.saveConfig(cfg);
    tokens.clearTokenCache();
    assert.equal(await pending, null, 'the earlier secret opened the token');
    assert.equal(await opens(secretOf('renewed')), null, 'the earlier secret was remembered');
    assert.equal(await opens(secretOf('later')), 'renewed', 'the later secret does not open the token');
    assert.deepEqual(onDisk(), [row('first'), row('renewed', 'later'), row('behind')]);
  });

  it('the token is gone afterwards: its secret opens nothing, now and at the next request', async () => {
    const pending = opens(secretOf('renewed'));
    assert.equal(await tokens.revokeToken('renewed'), true, 'fixture: the token was not there');
    assert.equal(await pending, null, 'the secret opened a token that is gone');
    assert.equal(await opens(secretOf('renewed')), null, 'the secret was remembered');
  });

  it('the token has other rights afterwards: its secret opens it with the rights it has now', async () => {
    const pending = tokens.findMatchingToken(secretOf('renewed'));
    editFile((token) => { token.rights.createSpaces = false; });
    loader.reloadConfig();
    const record = await pending;
    assert.equal(record?.id, 'renewed');
    assert.equal(record.rights.createSpaces, false, 'the token was opened with the rights it had before');
  });

  it('the secret is remembered, and the file that is read again has another one for the token: the earlier one opens nothing', async () => {
    assert.equal(await opens(secretOf('renewed')), 'renewed');
    editFile((token) => { Object.assign(token, row('renewed', 'later')); });
    loader.reloadConfig();
    assert.equal(await opens(secretOf('renewed')), null, 'the earlier secret still opens the token');
    assert.equal(await opens(secretOf('later')), 'renewed', 'the later secret does not open the token');
  });

  it('the file has another secret for a token whose lookup prefix is stored now: the earlier one opens nothing, and the later one keeps its prefix', async () => {
    delete loader.getConfig().tokens.find(t => t.id === 'renewed').prefix;
    editFile((token) => { Object.assign(token, row('renewed', 'later')); });
    assert.equal(await opens(secretOf('renewed')), null, 'the earlier secret opened the token');
    assert.deepEqual(onDisk(), [row('first'), row('renewed', 'later'), row('behind')]);
    assert.equal(await opens(secretOf('later')), 'renewed', 'the later secret does not open the token');
  });

  it('the log says that a lookup prefix was stored where one was, and not where the file has another secret for the token', async () => {
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const withoutPrefix = (id) => { delete loader.getConfig().tokens.find(t => t.id === id).prefix; };
    const lines = [];
    const stop = subscribeLogLines(line => { if (line.includes('Migrated lookup prefix')) lines.push(line); });
    try {
      withoutPrefix('renewed');
      editFile((token) => { Object.assign(token, row('renewed', 'later')); });
      await opens(secretOf('renewed'));
      withoutPrefix('behind');
      assert.equal(await opens(secretOf('behind')), 'behind');
    } finally { stop(); }
    assert.equal(lines.length, 1, `said for: ${lines.join(' | ')}`);
    assert.match(lines[0], /'behind'/);
  });
});
