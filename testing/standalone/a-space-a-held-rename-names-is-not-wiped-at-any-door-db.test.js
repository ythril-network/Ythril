/**
 * A space a held rename names is wiped at no door, and by no vote, until an operator has settled which data is whose (Q-1122).
 *
 * ## What it prevents
 *
 * A rename held after part of x had moved under y (`server/src/spaces/space-op-marker.ts`) leaves x's documents standing among y's. The rename
 * and delete doors refuse both spaces, and the wipe doors asked nothing: emptying y deleted x's documents for good, and emptying x answered
 * "wiped" over documents that still stood under y. Every way in is asked here, against one instance:
 *
 *  1. `POST /api/admin/spaces/:spaceId/wipe` and `POST /api/delete_space_data` answer `409` with the same sentence, which names both ids, for x
 *     and for y, and nothing is deleted. A space the rename does not name is wiped (the control).
 *  2. A wipe that did not come through a door (a vote the network passed) ends its attempt with the same refusal, deletes nothing and stays owed.
 *  3. `DELETE /api/spaces/:id` refuses both spaces the same way, and both stay configured.
 *  4. What the held rename does not name goes on: a network still heals the alias of a space its publisher renamed. A rename under way stops that
 *     heal for its few seconds; one held for weeks would stop it for weeks.
 *  5. A retired id (a pre-6.0 grouping's) that is the old or the new id of a rename still standing, held or not, is not purged: `409`
 *     `retired_purge_rename_stands` at both doors, and the data the rename had moved there stays.
 *  6, 7. The new space of a rename that stands without a verdict is refused like a held one's: at both wipe doors, and by a vote's wipe.
 *  8. So is the OLD space of a rename that failed part way, in whole or for some kinds of records: what had moved would come back (Q-1153).
 *
 * Red at the commit before the fix: every wipe of x and y answers 200 and the documents are gone.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-space-a-held-rename-names-is-not-wiped-at-any-door-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-held-wipe-q1122-');
const IDS = ['hw-x', 'hw-y', 'hw-z'];

describe('a space a held rename names is not wiped', { skip }, () => {
  let mongo, loader, server, headers;
  const factIds = async (id) => (await mongo.col(`${id}_facts`).find({}).toArray()).map(d => d._id);

  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'held-wipe', instanceLabel: 'self', tokens: [], networks: [],
      spaces: ['general', ...IDS].map(id => ({ id, label: id, folders: [], completeLinkage: true, ...(id === 'general' ? { builtIn: true } : {}) })),
      pendingSpaceOp: { type: 'rename', spaceId: 'hw-x', newId: 'hw-y', startedAt: new Date().toISOString(), newIdTaken: true },
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo('heldwipe');
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    for (const id of IDS) await mongo.col(`${id}_facts`).insertOne({ _id: `${id}-f`, spaceId: id, fact: 'x' });
    const tokens = await import('../../server/dist/auth/tokens.js');
    const key = (await tokens.createToken({ name: 'held-wipe-admin', admin: true })).plaintext;
    headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  const DOORS = {
    'POST /api/admin/spaces/:spaceId/wipe': (id) => [`/api/admin/spaces/${id}/wipe`, { confirm: true }],
    'POST /api/delete_space_data': (id) => ['/api/delete_space_data', { space: id, confirm: true }],
  };
  const wipe = async (door, id) => {
    const [url, body] = DOORS[door](id);
    const r = await fetch(`${server.url}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };

  it('1. both wipe doors answer 409 with one sentence naming both ids, delete nothing, and still wipe another space', async () => {
    for (const door of Object.keys(DOORS)) {
      for (const id of ['hw-x', 'hw-y']) {
        const { status, text } = await wipe(door, id);
        assert.deepEqual(await factIds(id), [`${id}-f`], `${door} emptied ${id} while a held rename names it`);
        assert.equal(status, 409, `${door} answered ${status} for ${id}: ${text.slice(0, 300)}`);
        assert.match(text, new RegExp(`Cannot wipe space '${id}': a rename of 'hw-x' to 'hw-y' was interrupted`), `${door} does not say why ${id} cannot be wiped`);
        assert.match(text, /behind/, `${door} tells the admin to remove the whole marker, and with it every other held rename: ${text.slice(0, 600)}`);
      }
      await mongo.col('hw-z_facts').updateOne({ _id: 'hw-z-f' }, { $set: { spaceId: 'hw-z', fact: 'x' } }, { upsert: true });
      const other = await wipe(door, 'hw-z');
      assert.equal(other.status, 200, `control: ${door} refused a space the held rename does not name: ${other.text.slice(0, 300)}`);
      assert.deepEqual(await factIds('hw-z'), [], `control: ${door} answered 200 and emptied nothing`);
    }
  });

  it('2. a wipe no door asked for ends its attempt with the refusal, deletes nothing and stays owed', async () => {
    const runner = await import('../../server/dist/spaces/space-act-runner.js');
    const settled = await runner.runSpaceAct(runner.registerOwnSpaceAct({ kind: 'wipe', localId: 'hw-y' }));
    assert.deepEqual(await factIds('hw-y'), ['hw-y-f'], 'the wipe\'s own body emptied a space a held rename names');
    assert.equal(settled.ok, false, `the wipe was settled as done: ${JSON.stringify(settled)}`);
    assert.equal(settled.cause?.name, 'SpaceHeldByRenameError', `the attempt failed for another reason: ${settled.error ?? settled.cause}`);
    assert.deepEqual((loader.getConfig().pendingSpaceActs ?? []).map(a => [a.kind, a.localId]), [['wipe', 'hw-y']], 'the refused wipe is no longer owed');
  });

  it('3. the delete door answers 409 with the sentence naming both ids, and both spaces stay', async () => {
    for (const id of ['hw-x', 'hw-y']) {
      const r = await fetch(`${server.url}/api/spaces/${id}`, { method: 'DELETE', headers, body: JSON.stringify({ confirm: true }) });
      const text = await r.text();
      assert.equal(r.status, 409, `DELETE /api/spaces/${id} answered ${r.status}: ${text.slice(0, 300)}`);
      assert.match(text, new RegExp(`Cannot delete space '${id}': a rename of 'hw-x' to 'hw-y' was interrupted`));
      assert.ok(loader.getConfig().spaces.some(s => s.id === id), `${id} left the config`);
    }
  });

  it('4. an alias of a space the held rename does not name is still healed', async () => {
    const { healAnnouncedAliases } = await import('../../server/dist/networks/network-spaces.js');
    const net = {
      id: 'hw-net', label: 'hw', type: 'pubsub', origin: 'joined', spaces: ['hw-z'], pendingRounds: [],
      members: [{ instanceId: 'hw-pub', label: 'pub', url: 'http://pub.invalid', direction: 'pull' }],
    };
    loader.mutateConfig(cfg => { cfg.networks.push(net); });
    await healAnnouncedAliases('hw-net', 'hw-pub', ['hw-network-id'], { 'hw-network-id': 'hw-z' });
    assert.deepEqual(loader.getConfig().networks.find(n => n.id === 'hw-net').spaceMap, { 'hw-network-id': 'hw-z' }, 'a held rename of two other spaces stopped the heal');
  });

  it('5. a retired id a rename moved data under is not purged at either door until that rename is over', async () => {
    const op = { type: 'rename', spaceId: 'hw-x', newId: 'hw-r', startedAt: new Date().toISOString() };
    const standing = loader.getConfig().pendingSpaceOp;
    await mongo.col('hw-r_facts').insertOne({ _id: 'hw-r-f', spaceId: 'hw-x', fact: 'x' });
    const purge = async (url, body) => {
      const r = await fetch(`${server.url}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    };
    const PURGES = [['/api/admin/views/retired/hw-r/purge', {}], ['/api/view_purge_retired', { id: 'hw-r' }]];
    try {
      for (const marker of [{ ...op, newIdTaken: true }, op]) {
        loader.mutateConfig(cfg => { cfg.retiredSpaceIds = ['hw-r']; cfg.pendingSpaceOp = marker; });
        for (const [url, body] of PURGES) {
          const { status, text } = await purge(url, body);
          assert.deepEqual(await factIds('hw-r'), ['hw-r-f'], `${url} deleted what the rename had moved: hw-x's documents are gone`);
          assert.equal(status, 409, `${url} answered ${status}: ${text.slice(0, 300)}`);
          assert.match(text, /retired_purge_rename_stands/);
        }
      }
      // The OLD id, retired by a hand that put its row back as a grouping: what had not moved yet stands there.
      loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { ...op, spaceId: 'hw-r', newId: 'hw-y', newIdTaken: true }; });
      const old = await purge(...PURGES[0]);
      assert.deepEqual([old.status, await factIds('hw-r')], [409, ['hw-r-f']], `the purge of a held rename's old id: ${old.text.slice(0, 300)}`);
      loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
      const { status, text } = await purge(...PURGES[0]);
      assert.deepEqual([status, await factIds('hw-r')], [200, []], `control: the purge after the rename is over: ${text.slice(0, 300)}`);
    } finally { loader.mutateConfig(cfg => { cfg.pendingSpaceOp = standing; delete cfg.retiredSpaceIds; }); }
  });

  /** The marker of the same rename before anyone stored a verdict: a refused commit whose move back failed leaves it so, with the new id configured. */
  const withoutVerdict = async (run) => {
    const standing = loader.getConfig().pendingSpaceOp;
    await mongo.col('hw-y_facts').updateOne({ _id: 'hw-y-f' }, { $set: { spaceId: 'hw-y', fact: 'x' } }, { upsert: true });
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'hw-x', newId: 'hw-y', startedAt: new Date().toISOString() }; });
    try { await run(); } finally { loader.mutateConfig(cfg => { cfg.pendingSpaceOp = standing; }); }
  };

  it('6. the new space of a rename nobody has judged yet is wiped at no door', () => withoutVerdict(async () => {
    // A caller of its own: the tool door limits the destructive calls of one token, and the cases above have made theirs.
    const tokens = await import('../../server/dist/auth/tokens.js');
    headers = { ...headers, Authorization: `Bearer ${(await tokens.createToken({ name: 'held-wipe-admin-2', admin: true })).plaintext}` };
    for (const door of Object.keys(DOORS)) {
      const { status, text } = await wipe(door, 'hw-y');
      assert.deepEqual(await factIds('hw-y'), ['hw-y-f'], `${door} emptied hw-y, where documents of hw-x may stand`);
      assert.equal(status, 409, `${door} answered ${status}: ${text.slice(0, 300)}`);
      assert.match(text, /Cannot wipe space 'hw-y': a rename of 'hw-x' to 'hw-y' is not over/);
      assert.doesNotMatch(text, /config\.json/, `${door} tells the admin to edit the config of a rename that can still end by itself: ${text.slice(0, 600)}`);
    }
  }));

  it('8. the OLD space of a rename that failed part way is wiped at no door, in whole or for some kinds of records (Q-1153)', async () => {
    const standing = loader.getConfig().pendingSpaceOp;
    const tokens = await import('../../server/dist/auth/tokens.js');
    headers = { ...headers, Authorization: `Bearer ${(await tokens.createToken({ name: 'held-wipe-admin-3', admin: true })).plaintext}` };
    await mongo.col('hw-x_facts').updateOne({ _id: 'hw-x-f' }, { $set: { spaceId: 'hw-x', fact: 'x' } }, { upsert: true });
    // The new id is free, so the rename still ends by itself: what had moved to it would be there again after the wipe.
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'hw-x', newId: 'hw-free', startedAt: new Date().toISOString(), mayHaveMoved: true }; });
    try {
      for (const [door, request] of Object.entries(DOORS)) {
        for (const types of [undefined, ['facts']]) {
          const [url, body] = request('hw-x');
          const r = await fetch(`${server.url}${url}`, { method: 'POST', headers, body: JSON.stringify({ ...body, ...(types ? { types } : {}) }) });
          const text = await r.text();
          assert.deepEqual(await factIds('hw-x'), ['hw-x-f'], `${door} emptied hw-x (${types ?? 'every kind'}) while its rename is not over`);
          assert.equal(r.status, 409, `${door} answered ${r.status} (${types ?? 'every kind'}): ${text.slice(0, 300)}`);
          assert.match(text, /Cannot wipe space 'hw-x': a rename of 'hw-x' to 'hw-free' is not over/);
        }
      }
    } finally { loader.mutateConfig(cfg => { cfg.pendingSpaceOp = standing; }); }
  });

  it('7. nor by a wipe no door asked for',() => withoutVerdict(async () => {
    const runner = await import('../../server/dist/spaces/space-act-runner.js');
    const settled = await runner.runSpaceAct(runner.registerOwnSpaceAct({ kind: 'wipe', localId: 'hw-y' }));
    assert.deepEqual(await factIds('hw-y'), ['hw-y-f'], 'the wipe\'s own body emptied hw-y, where documents of hw-x may stand');
    assert.equal(settled.cause?.name, 'SpaceHeldByRenameError', `the attempt ended for another reason: ${settled.error ?? settled.cause}`);
  }));
});
