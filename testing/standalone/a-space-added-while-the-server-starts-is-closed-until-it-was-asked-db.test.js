/**
 * A space that another hand writes into `config.json` while the server starts, after the start has asked every space, is closed like one added later.
 *
 * ## The rule
 *
 * A start asks every space for links from before 5.0 and only then serves. A row that comes in after that question, and that a write of the start takes
 * in before the file is watched, has been asked by nobody: it takes no writes, a reload runs as soon as the file is watched, and that reload asks it.
 * With nothing old it is served; with an old list it stays closed. A start over a file that nobody else touched reloads nothing, and the first-run
 * set-up, whose writes are the server's own, closes nothing.
 *
 * ## How the edit is put into the start
 *
 * A preloaded module writes the rows when the start builds the first index of the built-in space, which is after the question and before the app is
 * made. The product has no hook for it.
 *
 * Requires a prior `npm run build` in server/. Skips when no harness Mongo is reachable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeTestMongo, mongoSkipReason, openTestMongo } from './_mongo-harness.mjs';
import { START_MS, startServer } from './_server-start.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SUITE = 'handaddedatstart';
const OLD = 'old-at-start';
const CLEAN = 'clean-at-start';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-added-at-start-'));
const CONFIG = path.join(root, 'config.json');
process.env['CONFIG_PATH'] = CONFIG;
process.env['DATA_ROOT'] = path.join(root, 'data');
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const file = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const rowOf = (id) => file().spaces.find(s => s.id === id);
const row = (id) => ({ id, label: id, folders: [], completeLinkage: true, meta: { suppressEmbeddings: true } });
let db, adminKey;

/** While `fn` runs, every server that starts has the rows written into its settings file in the middle of its start. */
async function addingDuringTheStart(rows, fn) {
  const serverPackage = pathToFileURL(path.resolve('server/package.json')).href;
  const preload = `import fs from 'node:fs'; import { createRequire } from 'node:module';
    const { Collection } = createRequire(${JSON.stringify(serverPackage)})('mongodb');
    const real = Collection.prototype.createIndex; let done = false;
    Collection.prototype.createIndex = function (...args) {
      if (!done && this.collectionName.startsWith('general_')) {
        done = true;
        const config = JSON.parse(fs.readFileSync(${JSON.stringify(CONFIG)}, 'utf8'));
        config.spaces.push(...${JSON.stringify(rows)});
        fs.writeFileSync(${JSON.stringify(CONFIG)}, JSON.stringify(config, null, 2), { mode: 0o600 });
        process.stderr.write('THE ROWS WERE ADDED\\n');
      }
      return Reflect.apply(real, this, args);
    };`;
  const before = process.env['NODE_OPTIONS'];
  process.env['NODE_OPTIONS'] = `--import=data:text/javascript,${encodeURIComponent(preload)}`;
  try { return await fn(); } finally {
    if (before === undefined) delete process.env['NODE_OPTIONS']; else process.env['NODE_OPTIONS'] = before;
  }
}

const post = async (server, url, body, token = adminKey) => {
  const r = await fetch(`http://127.0.0.1:${server.port}${url}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: r.status, text, body: json };
};
const writeInto = (server, id) => post(server, `/api/brain/spaces/${id}/facts`, { fact: `late into ${id}`, type: 'note' });

describe('a settings file that another hand changes while the server starts', { skip }, () => {
  before(async () => {
    db = (await openTestMongo(SUITE)).getDb();
    await db.collection(`${OLD}_facts`).insertOne({ _id: 'f-1', spaceId: OLD, fact: 'a fact with a link', entityIds: ['e-1'], seq: 1 });
    await db.collection(`${OLD}_entities`).insertOne({ _id: 'e-1', spaceId: OLD, name: 'E', type: 'thing', seq: 2 });
    fs.writeFileSync(CONFIG, JSON.stringify({
      instanceId: 'added-at-start-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [], completeLinkage: true, meta: { suppressEmbeddings: true } }],
    }, null, 2), { mode: 0o600 });
    const loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    adminKey = (await (await import('../../server/dist/auth/tokens.js')).createToken({ name: 'admin', admin: true })).plaintext;
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is not reloaded by a start when no other hand touched it', { timeout: 2 * START_MS }, async () => {
    const server = await startServer({ root, suite: SUITE });
    try {
      assert.ok(server.listened(), server.said().slice(-1500));
      assert.ok(!server.said().includes('config.json changed on disk'), 'a start reloaded a file that nobody changed');
    } finally { await server.stop(); }
  });

  it('closes a space that a write of the start took in, and asks it by a reload once the file is watched', { timeout: 2 * START_MS }, async () => {
    const oldRecords = await db.collection(`${OLD}_facts`).find({}).toArray();
    const server = await addingDuringTheStart([row(OLD), row(CLEAN)], () => startServer({ root, suite: SUITE }));
    try {
      assert.ok(server.listened(), server.said().slice(-1500));
      assert.ok(server.said().includes('THE ROWS WERE ADDED'), 'the rows were never written');
      const refused = await writeInto(server, OLD);
      assert.equal(refused.body?.code, 'space_being_checked', `'${OLD}' takes writes although nobody asked it: ${refused.status} ${refused.text}`);
      const line = () => server.said().split('\n').find(l => l.includes('[ERROR]') && l.includes(`'${OLD}'`) && l.includes('before 5.0'));
      await waitFor(() => line() !== undefined, 30_000, 100, () => server.said().slice(-1500), { what: 'the owed reload to ask the space with old links' });
      await waitFor(() => rowOf(CLEAN)?.completeLinkage === true && rowOf(CLEAN).indexStatus !== undefined, 30_000, 100,
        () => server.said().slice(-1500), { what: 'the owed reload to open the space that holds nothing old' });
      const written = await writeInto(server, CLEAN);
      assert.equal(written.status, 201, written.text);
      assert.equal((await writeInto(server, OLD)).body?.code, 'space_being_checked', 'the space with old links was opened');
      assert.deepEqual(await db.collection(`${OLD}_facts`).find({}).toArray(), oldRecords);
    } finally { await server.stop(); }
  });

  it('is closed by nothing that the first-run set-up writes', { timeout: 2 * START_MS }, async () => {
    fs.rmSync(CONFIG);
    await db.dropDatabase();
    const server = await startServer({ root, suite: SUITE });
    try {
      assert.ok(server.listened(), server.said().slice(-1500));
      const set = await post(server, '/api/setup/json', { label: 'first run' }, null);
      assert.equal(set.status, 201, set.text);
      const written = await post(server, '/api/brain/spaces/general/facts', { fact: 'first', type: 'note' }, set.body.plaintext);
      assert.notEqual(written.body?.code, 'space_being_checked', written.text);
      assert.ok(!server.said().includes('lists new space'), server.said().slice(-1500));
    } finally { await server.stop(); }
  });
});
