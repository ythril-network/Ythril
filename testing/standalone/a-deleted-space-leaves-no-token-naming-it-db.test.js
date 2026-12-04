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
  let server; let loader; let tokens; let lifecycle; let reach; let AREAS; let adminKey; let renamer;

  before(async () => {
    await openTestMongo('q121tokenspaces');
    await boot(dir, { networks: [], spaces: ['keep', 'gone', 'gone2', 'rx'] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    renamer = await import('../../server/dist/spaces/rename.js');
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

  // ── The review of bundle-33 (fix-server): what the first cut left open ───────────────────────────────────────────────────────────

  async function callRest(method, route, body) {
    const r = await fetch(`${server.url}${route}`, {
      method, headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: r.status, body: json };
  }
  const ghostToken = (id, perSpace, spaces) => ({ id, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace, spaceAdmin: { floor: false, spaces } } });
  const walk = () => import('../../server/dist/config/migrate-dangling-token-spaces.js');

  it('S2: a mint or an edit that names a space this instance does not carry is refused, naming the id; carried ids are taken', async () => {
    for (const [what, r] of [['a row', rights(['nowhere'], [])], ['a space-admin grant', rights(['keep'], ['nowhere'])]]) {
      const res = await callRest('POST', '/api/tokens', { name: `unknown-${what}`, rights: r });
      assert.equal(res.status, 400, `a mint naming an unknown space in ${what} was answered ${res.status}: ${JSON.stringify(res.body)}`);
      assert.match(JSON.stringify(res.body), /nowhere/, `the refusal for ${what} does not name the id`);
    }
    const id = await mint('victim', ['keep'], ['keep']);
    for (const [what, r] of [['a row', rights(['keep', 'nowhere'], ['keep'])], ['a space-admin grant', rights(['keep'], ['keep', 'nowhere'])]]) {
      const res = await callRest('PATCH', `/api/tokens/${id}`, { rights: r });
      assert.equal(res.status, 400, `an edit naming an unknown space in ${what} was answered ${res.status}: ${JSON.stringify(res.body)}`);
      assert.match(JSON.stringify(res.body), /nowhere/, `the refusal for ${what} does not name the id`);
    }
    assert.deepEqual(Object.keys(stored(id).rights.perSpace), ['keep'], 'a refused edit wrote the rights');
    const ok = await callRest('POST', '/api/tokens', { name: 'carried', rights: rights(['keep', 'general'], ['general']) });
    assert.equal(ok.status, 201, `a mint naming carried spaces (one the built-in general) was refused: ${JSON.stringify(ok.body)}`);
  });

  it('S2: a space administrator minting outside its scope gets the same refusal for a carried and an uncarried id, so the answer does not say which ids exist', async () => {
    const { plaintext } = await tokens.createToken({ name: 'keep-admin', rights: rights(['keep'], ['keep']) });
    const asKeepAdmin = async (ids) => {
      const r = await fetch(`${server.url}/api/tokens`, {
        method: 'POST', headers: { Authorization: `Bearer ${plaintext}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `probe-${ids.join('-')}`, rights: rights(ids, []) }),
      });
      return r.status;
    };
    const carried = await asKeepAdmin(['rx']);
    const uncarried = await asKeepAdmin(['nowhere']);
    assert.equal(carried, 403, `a mint outside the space administrator's scope naming a carried id was answered ${carried}`);
    assert.equal(uncarried, carried, `a carried id answers ${carried} and an uncarried one ${uncarried}: the status tells a space administrator which ids exist`);
  });

  it('S2: the boot keeps every id this instance carries: the built-in general on a damaged config, a network space, the local side of a spaceMap', async () => {
    const { stripDanglingTokenSpaces } = await walk();
    const config = {
      spaces: [{ id: 'keep' }], // `general` absent: a damaged config
      networks: [{ id: 'n1', spaces: ['netsp'], spaceMap: { remote: 'aliased' } }],
      tokens: [ghostToken('t-carried', { general: row('read'), netsp: row('read'), aliased: row('read'), keep: row('read') }, ['general', 'netsp', 'aliased'])],
    };
    assert.deepEqual(stripDanglingTokenSpaces(config), [], 'the boot step changed a token that names only carried spaces');
    assert.deepEqual(Object.keys(config.tokens[0].rights.perSpace).sort(), ['aliased', 'general', 'keep', 'netsp'], 'the boot stripped a carried id from the rows');
    assert.deepEqual(config.tokens[0].rights.spaceAdmin.spaces, ['general', 'netsp', 'aliased'], 'the boot stripped a carried id from the space-admin list');
  });

  it('S3: a space renamed to `constructor` moves the row, and an inherited property name is not a row', async () => {
    const { moveSpaceInToken } = await walk();
    const t = ghostToken('t-ctor', { x: row('write') }, ['x']);
    assert.equal(moveSpaceInToken(t, 'x', 'constructor'), true);
    assert.ok(Object.hasOwn(t.rights.perSpace, 'constructor'), 'the row did not move to the id `constructor`');
    assert.equal(Object.hasOwn(t.rights.perSpace, 'x'), false, 'the row stayed under the old id');
    const bare = ghostToken('t-bare', { keep: row('read') }, []);
    assert.equal(moveSpaceInToken(bare, 'toString', null), false, 'an inherited property name was read as a row and reported a change');
  });

  it('S6: the boot step logs one line per token naming the space ids it removed, and no token value', async () => {
    const { stripDanglingTokenSpaces } = await walk();
    const config = {
      spaces: [{ id: 'keep' }], networks: [],
      tokens: [ghostToken('t-one', { 'ghost-a': row('read'), 'ghost-b': row('read'), keep: row('read') }, ['ghost-a']), ghostToken('t-two', { 'ghost-c': row('read') }, [])],
    };
    config.tokens[0].hash = 'SECRET-HASH-VALUE';
    const lines = [];
    const real = console.log;
    console.log = (...a) => { lines.push(a.join(' ')); };
    try { stripDanglingTokenSpaces(config); } finally { console.log = real; }
    const out = lines.join('\n');
    assert.match(out, /token t-one: ghost-a, ghost-b/, `no line names the space ids removed from token t-one: ${out}`);
    assert.match(out, /token t-two: ghost-c/, `no line names the space ids removed from token t-two: ${out}`);
    assert.doesNotMatch(out, /SECRET-HASH-VALUE/, 'a token value reached the log');
  });

  it('S7: the proxy migration takes a proxy id out of tokens through the one walk, and the two agree', async () => {
    const { migrateProxiesToViews } = await import('../../server/dist/config/migrate-proxies-to-views.js');
    const cfg = {
      spaces: [{ id: 'keep', label: 'keep', folders: [] }, { id: 'px', label: 'px', folders: [], proxyFor: ['keep'] }], networks: [],
      tokens: [ghostToken('t-px', { px: row('read'), keep: row('read') }, ['px', 'keep'])],
    };
    migrateProxiesToViews(cfg);
    assert.deepEqual(Object.keys(cfg.tokens[0].rights.perSpace), ['keep']);
    assert.deepEqual(cfg.tokens[0].rights.spaceAdmin.spaces, ['keep']);
    const src = stripComments(fs.readFileSync('server/src/config/migrate-proxies-to-views.ts', 'utf8'));
    assert.match(src, /moveSpaceInToken\(token, proxy\.id, null\)/, 'the proxy migration walks a token\'s space ids itself instead of calling moveSpaceInToken');
    assert.doesNotMatch(src, /in rights\.perSpace/, 'the inline copy of the walk is still in the proxy migration');
  });

  it('S8: renaming a space moves a token\'s rows and space-admin grant to the new id, on the real rename', async () => {
    const id = await mint('renamed-holder', ['rx', 'keep'], ['rx']);
    await renamer.renameSpace('rx', 'ry');
    assert.deepEqual(Object.keys(stored(id).rights.perSpace).sort(), ['keep', 'ry'], 'the token lost its row for the renamed space');
    assert.equal(stored(id).rights.perSpace.ry.knowledge, 'write', 'the rung was not carried');
    assert.deepEqual(stored(id).rights.spaceAdmin.spaces, ['ry'], 'the space-admin grant did not follow the rename');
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
