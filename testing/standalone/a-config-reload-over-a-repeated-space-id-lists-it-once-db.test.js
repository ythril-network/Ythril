/**
 * A config reload over a file that lists one space id twice lists it once, saves the healed file once and writes one audit row
 * `space.reload_duplicate_dropped` naming the id, from the watcher and from `POST /api/admin/reload-config` alike; and a merge that drops
 * such a row from another hand's file audits it the same way (Q-1122, challenge F7, vet I2, S2, S4).
 *
 * ## What it prevents
 *
 * `reloadConfig` never asked whether a space id was there twice, and `applyConfigFromDisk` (`server/src/app.ts`) saves only for a space it
 * kept or removed, so a reload over a repeated id served two rows, left the file as it was and said nothing. Now the one-row-per-id step in
 * `applyConfigOverlays` drops the second row, writes the audit row itself through `logInternalAudit` (`SPACE_RELOAD_DUPLICATE_DROPPED_OPERATION`,
 * a member of `CONFIG_RELOAD_OPERATIONS`, documented with the other reload rows), and a heal counts among the reload's reasons to save. A row
 * the merge in `configFile.replace` drops (another hand's file holding an id twice, `a-config-merge-over-a-repeated-space-id-keeps-the-other-hands-edits`)
 * is audited by the same step, or the drop leaves no trace once the next reload reads a clean file.
 *
 * ## Cases
 *
 *  1. The watcher: `rl-one` written twice by another hand: memory and config.json list it once (the first row), one save, one audit row.
 *  2. `POST /api/admin/reload-config` over `rl-two` written twice: 200, memory, config.json and `GET /api/spaces` list it once, one save, one
 *     audit row; the operation is exported under its name and is a member of `CONFIG_RELOAD_OPERATIONS`.
 *  3. A save that merges another hand's file holding `rl-three` twice writes one audit row naming `rl-three`.
 *  4. A reload over a file holding `rl-one` as a real space and as a pre-6.0 proxy keeps the space in its network and makes no view of it: were the
 *     proxy converted before the drop, the conversion would take the id out of every network and every token's rights.
 *  5. A reload whose heal cannot be saved goes on: it is answered 200 with one row in memory, and the next reload saves the heal.
 *
 * Red at d03b04db8: each reload keeps both rows in memory, saves nothing and writes no such audit row; the merge writes no such row.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-config-reload-over-a-repeated-space-id-lists-it-once-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { refuseWrites } from './_refused-writes.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-reload-repeat-q1122-');
const FILE = process.env['CONFIG_PATH'];
const OPERATION = 'space.reload_duplicate_dropped';
const IDS = ['rl-one', 'rl-two', 'rl-three'];

/** Another hand writes config.json: the file as it is, with a second row of `id` after the first, and `extra` laid over the top level. */
function writeRepeated(id, extra = {}) {
  const now = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const first = now.spaces.find(s => s.id === id);
  now.spaces.push({ ...first, label: `${id} second row`, meta: { ...(first.meta ?? {}), purpose: `the second row of ${id}` } });
  fs.writeFileSync(FILE, JSON.stringify({ ...now, ...extra }, null, 2), { mode: 0o600 });
}

describe('a config reload over a repeated space id lists it once', { skip }, () => {
  let mongo, loader, server, adminKey;
  const inMemory = (id) => loader.getConfig().spaces.filter(s => s.id === id).map(s => s.label);
  const onDisk = (id) => JSON.parse(fs.readFileSync(FILE, 'utf8')).spaces.filter(s => s.id === id).map(s => s.label);
  const rowsOf = (id) => auditRowsOf(mongo, { operation: OPERATION, spaceId: id });

  before(async () => {
    fs.writeFileSync(FILE, JSON.stringify({
      instanceId: 'reload-repeat', instanceLabel: 'self', tokens: [], networks: [],
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [], meta: { suppressEmbeddings: true } },
        ...IDS.map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })),
      ],
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo('dupspacereload');
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    for (const id of ['general', ...IDS]) await initSpace(id);
    const tokens = await import('../../server/dist/auth/tokens.js');
    adminKey = (await tokens.createToken({ name: 'reload-repeat-admin', admin: true })).plaintext;
    server = await listenApp();   // starts the config watcher, as a booted instance does
    await loader.flushConfig();
  });
  after(async () => {
    await server?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  it('1. the watcher\'s reload lists the id once, saves once and writes one audit row', async () => {
    const before = loader.configWriteGeneration();
    writeRepeated('rl-one', { instanceLabel: 'watched' });
    await waitFor(() => loader.getConfig().instanceLabel === 'watched', 20_000, 100, 'the config watcher never reloaded the edited file');
    await loader.runConfigReload(async () => {});   // under the reload lock: the watcher's reload has ended
    assert.deepEqual(inMemory('rl-one'), ['rl-one'], `the rows of rl-one in memory after the watcher's reload: ${JSON.stringify(inMemory('rl-one'))}`);
    assert.deepEqual(onDisk('rl-one'), ['rl-one'], 'the watcher\'s reload did not save the healed file');
    assert.equal(loader.configWriteGeneration() - before, 1, `the watcher's reload saved ${loader.configWriteGeneration() - before} times`);
    const rows = await rowsOf('rl-one');
    assert.deepEqual(rows.map(r => [r.operation, r.spaceId]), [[OPERATION, 'rl-one']], `the audit rows of the drop: ${JSON.stringify(rows)}`);
  });

  it('2. POST /api/admin/reload-config lists the id once, saves once and writes one audit row', async () => {
    loader.stopConfigWatcher();   // from here on only the route reloads: its reload is the one under test
    const before = loader.configWriteGeneration();
    writeRepeated('rl-two');
    const r = await fetch(`${server.url}/api/admin/reload-config`, { method: 'POST', headers: { Authorization: `Bearer ${adminKey}` } });
    assert.equal(r.status, 200, `the reload was answered ${r.status}: ${await r.text()}`);
    assert.deepEqual(inMemory('rl-two'), ['rl-two'], `the rows of rl-two in memory after the reload: ${JSON.stringify(inMemory('rl-two'))}`);
    assert.deepEqual(onDisk('rl-two'), ['rl-two'], 'the reload did not save the healed file');
    assert.equal(loader.configWriteGeneration() - before, 1, `the reload saved ${loader.configWriteGeneration() - before} times`);
    const listed = await (await fetch(`${server.url}/api/spaces`, { headers: { Authorization: `Bearer ${adminKey}` } })).json();
    assert.equal(listed.spaces.filter(s => s.id === 'rl-two').length, 1, `GET /api/spaces lists rl-two ${listed.spaces.filter(s => s.id === 'rl-two').length} times`);
    const rows = await rowsOf('rl-two');
    assert.deepEqual(rows.map(x => [x.operation, x.spaceId]), [[OPERATION, 'rl-two']], `the audit rows of the drop: ${JSON.stringify(rows)}`);

    const audit = await import('../../server/dist/audit/middleware.js');
    assert.equal(audit.SPACE_RELOAD_DUPLICATE_DROPPED_OPERATION, OPERATION, 'the operation is not exported under its name');
    assert.ok(Object.values(audit.CONFIG_RELOAD_OPERATIONS).includes(OPERATION), 'the operation is not a member of CONFIG_RELOAD_OPERATIONS');
  });

  it('3. a save that merges another hand\'s file holding an id twice audits the row it drops', async () => {
    writeRepeated('rl-three');
    // Pad the file so its signature differs on any filesystem: the save must see another hand's write and merge.
    fs.appendFileSync(FILE, '\n\n\n');
    const cfg = loader.getConfig();
    cfg.instanceLabel = 'saved over a hand edit';
    loader.saveConfig(cfg);
    assert.deepEqual(onDisk('rl-three'), ['rl-three'], `the merged file holds rl-three as ${JSON.stringify(onDisk('rl-three'))}`);
    const rows = await rowsOf('rl-three');
    assert.deepEqual(rows.map(x => [x.operation, x.spaceId]), [[OPERATION, 'rl-three']], `the audit rows of the merge's drop: ${JSON.stringify(rows)}`);
  });

  const reload = () => fetch(`${server.url}/api/admin/reload-config`, { method: 'POST', headers: { Authorization: `Bearer ${adminKey}` } });

  it('4. a reload over a real space and a pre-6.0 proxy under one id keeps the space, in its network, and makes no view', async () => {
    const network = {
      id: 'rl-net', label: 'rl-net', type: 'club', origin: 'created', syncSchedule: '', spaces: ['rl-one'], votingDeadlineHours: 24,
      createdAt: '2026-01-01T00:00:00.000Z', members: [], pendingRounds: [],
    };
    const proxy = { id: 'rl-one', label: 'rl-one the proxy', folders: [], proxyFor: ['rl-two'] };
    for (const [order, add] of [['the proxy last', 'push'], ['the proxy first', 'unshift']]) {
      const now = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      now.spaces[add](proxy);
      fs.writeFileSync(FILE, JSON.stringify({ ...now, networks: [network] }, null, 2), { mode: 0o600 });
      const r = await reload();
      assert.equal(r.status, 200, `${order}: the reload was answered ${r.status}: ${await r.text()}`);
      const cfg = loader.getConfig();
      assert.deepEqual(inMemory('rl-one'), ['rl-one'], `${order}: the rows of rl-one in memory: ${JSON.stringify(inMemory('rl-one'))}`);
      assert.deepEqual(cfg.networks.find(n => n.id === 'rl-net')?.spaces, ['rl-one'], `${order}: the space left its network`);
      assert.deepEqual((cfg.views ?? []).filter(v => v.migratedFrom === 'rl-one'), [], `${order}: a view was made of a live space`);
    }
  });

  it('5. a reload whose heal cannot be saved is answered 200 with one row in memory, and the next reload saves it', async () => {
    writeRepeated('rl-two');
    const restore = refuseWrites((p) => path.basename(p).startsWith(path.basename(FILE)) && !path.basename(p).includes('.duplicate-spaces-'));
    try {
      const r = await reload();
      assert.equal(r.status, 200, `a heal that could not be saved ended the reload: ${r.status} ${await r.text()}`);
      assert.deepEqual(inMemory('rl-two'), ['rl-two'], 'the reload serves two rows');
      assert.equal(onDisk('rl-two').length, 2, 'fixture: config.json was written although its write was refused');
    } finally { restore(); }
    assert.equal((await reload()).status, 200);
    assert.deepEqual(onDisk('rl-two'), ['rl-two'], 'the next reload did not save the heal');
  });
});
