/**
 * A space that leaves config leaves no token naming it (Q-121, bundle-33).
 *
 * ## The defect
 *
 * `removeSpaceFromConfig` (server/src/spaces/lifecycle.ts), the one removal every delete path makes, took the space out of `spaces`
 * and out of the personal views, and touched no token. A deleted space's id stayed in every token's `rights.perSpace` and
 * `rights.spaceAdmin.spaces`. A space created later under the same id was then reached, and administered, by every old token that
 * named it, without anyone granting it; and the token editor showed rows for a space that did not exist.
 *
 * ## The rule
 *
 * - In the same config write that takes a space out (the direct delete, the resumed delete), its id leaves every token's
 *   `rights.perSpace` and `rights.spaceAdmin.spaces`, and so the `spaces` scope REST derives from them.
 * - A list that becomes empty stays an empty list. It is never removed and the space-admin floor never changes: an absent scope on
 *   the wire means unrestricted. A token scoped only to the deleted space reaches nothing afterwards.
 * - A boot cleanup strips ids already dangling (no space in config carries them), and a second boot changes nothing and writes nothing.
 *
 * Read back on both doors: REST `GET /api/tokens` and MCP `list_tokens`.
 *
 * "Seen red" on the base: the deleted id is still in the tokens, and the boot leaves a dangling id in place.
 *
 * Needs a MongoDB (`npm run test:up`).
 *
 * Run: node --test testing/standalone/a-deleted-space-leaves-no-token-naming-it-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot, requireExport } from './_round-open-fixtures.mjs';
import { stripComments } from './_strip-comments.mjs';

const dir = tempInstance('ythril-q121-token-spaces-');
const skip = await mongoSkipReason();

describe('a space that leaves config leaves no token naming it', { skip }, () => {
  let server; let loader; let tokens; let lifecycle; let reach; let AREAS; let adminKey;

  before(async () => {
    await openTestMongo('q121tokenspaces');
    await boot(dir, { networks: [], spaces: ['keep', 'gone', 'gone2'] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    reach = await import('../../server/dist/auth/space-reach.js');
    ({ SPACE_AREAS: AREAS } = await import('../../server/dist/config/rights-shape.js'));
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  const row = (rung) => Object.fromEntries(AREAS.map(a => [a, rung]));
  const rights = (ids, adminOf) => ({
    instanceAdmin: false, createSpaces: false, floor: null,
    perSpace: Object.fromEntries(ids.map(id => [id, row('write')])),
    spaceAdmin: { floor: false, spaces: [...adminOf] },
  });
  /** A token with rows for `ids` and space admin of `adminOf`. */
  async function mint(name, ids, adminOf) {
    const { record } = await tokens.createToken({ name, rights: rights(ids, adminOf) });
    return record.id;
  }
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

  /** Assert, on both doors and on the stored record, that token `id` names exactly `left` (rows, space-admin list, the REST scope). */
  async function namesExactly(id, left, removed) {
    for (const [door, list] of [['REST GET /api/tokens', await rest()], ['MCP list_tokens', await mcp()]]) {
      const t = list.find(x => x.id === id);
      assert.ok(t, `${door} does not list the token`);
      assert.deepEqual(Object.keys(t.rights.perSpace).sort(), [...left].sort(),
        `${door}: rights.perSpace still names the removed space '${removed}' (a space created again under the id would be reached)`);
      assert.deepEqual(t.rights.spaceAdmin.spaces, left,
        `${door}: rights.spaceAdmin.spaces still names the removed space '${removed}' (a space created again under the id would be administered)`);
      if (door.startsWith('REST')) {
        assert.ok(Array.isArray(t.spaces), `${door}: the token's scope became absent (unrestricted) instead of a list`);
        assert.deepEqual([...t.spaces].sort(), [...left].sort(), `${door}: the scope still names '${removed}'`);
      }
    }
    const s = stored(id);
    assert.ok(Array.isArray(s.rights.spaceAdmin.spaces), 'the stored space-admin list was removed rather than emptied');
    assert.equal(s.rights.spaceAdmin.floor, false, 'the space-admin floor changed: an emptied list must never widen to every space');
  }

  it('a direct delete takes the id out of every token, and a token scoped only to it keeps empty lists and reaches nothing', async () => {
    const both = await mint('both', ['keep', 'gone'], ['keep', 'gone']);
    const only = await mint('only', ['gone'], ['gone']);
    assert.equal(await lifecycle.removeSpace('gone'), true, 'the delete did not complete');
    await namesExactly(both, ['keep'], 'gone');
    await namesExactly(only, [], 'gone');
    const r = stored(only).rights;
    assert.equal(reach.reachesSpace(r, 'keep'), false, 'a token scoped only to the deleted space was widened to another space');
    assert.equal(reach.reachesSpace(r, 'gone'), false, 'a token scoped only to the deleted space still reaches its id');
    assert.equal(stored(both).rights.perSpace.keep.knowledge, 'write', 'the row of the space that stays was changed');
  });

  it('a resumed delete (its marker found at boot) takes the id out the same way', async () => {
    const both = await mint('both2', ['keep', 'gone2'], ['gone2', 'keep']);
    const only = await mint('only2', ['gone2'], ['gone2']);
    const cfg = loader.getConfig();
    cfg.pendingSpaceOp = { type: 'delete', spaceId: 'gone2', startedAt: new Date().toISOString() };
    loader.saveConfig(cfg);
    await lifecycle.reconcilePendingSpaceOp();
    assert.equal(loader.getConfig().spaces.some(s => s.id === 'gone2'), false, 'the resumed delete did not complete');
    await namesExactly(both, ['keep'], 'gone2');
    await namesExactly(only, [], 'gone2');
  });

  it('the boot strips an id no space carries, and a second boot changes nothing and writes nothing', async () => {
    const id = await mint('dangling', ['keep'], ['keep']);
    await loader.flushConfig();
    const file = process.env['CONFIG_PATH'];
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = onDisk.tokens.find(x => x.id === id);
    t.rights.perSpace.ghost = row('admin');
    t.rights.spaceAdmin.spaces.push('ghost');
    fs.writeFileSync(file, JSON.stringify(onDisk), { mode: 0o600 });

    const cleanup = await requireExport('../../server/dist/config/migrate-dangling-token-spaces.js', 'stripDanglingTokenSpacesOnBoot',
      'the boot step that strips the ids of spaces deleted before this fix');
    /** What server/src/index.ts does at boot: load, then the cleanup with the loader's own save. */
    const bootLoad = () => { loader.loadConfig(); return cleanup(loader.getConfig(), loader.saveConfig); };

    assert.deepEqual(bootLoad(), [id], 'the boot step did not report the one token it had to change');
    await namesExactly(id, ['keep'], 'ghost');
    await loader.flushConfig();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).tokens.find(x => x.id === id);
    assert.equal(saved.rights.perSpace.ghost, undefined, 'the cleanup was not written to config.json: the next boot finds the dangling id again');

    const textBefore = fs.readFileSync(file, 'utf8');
    const mtimeBefore = fs.statSync(file).mtimeMs;
    assert.deepEqual(bootLoad(), [], 'a second boot found something to change');
    await loader.flushConfig();
    assert.equal(fs.readFileSync(file, 'utf8'), textBefore, 'a second boot changed config.json');
    assert.equal(fs.statSync(file).mtimeMs, mtimeBefore, 'a second boot wrote config.json with nothing to change');
  });

  it('the boot runs that step after loading the config, on every start that is not first-run setup', () => {
    const src = stripComments(fs.readFileSync('server/src/index.ts', 'utf8'));
    const boot = src.slice(src.indexOf('if (!isFirstRun)'));
    assert.ok(src.includes('if (!isFirstRun)'), 'the boot block this case reads is gone; read where the boot migrations moved');
    const load = boot.indexOf('loadConfig()');
    const step = boot.indexOf('stripDanglingTokenSpacesOnBoot(getConfig(), saveConfig)');
    assert.ok(step > 0, 'server/src/index.ts does not run the cleanup of dangling token space ids at boot');
    assert.ok(load >= 0 && load < step, 'the cleanup runs before the config is loaded');
  });
});
