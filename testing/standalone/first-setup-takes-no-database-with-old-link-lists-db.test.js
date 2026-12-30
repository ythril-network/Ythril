/**
 * First setup is refused over a database whose space `general` still holds links in the form from before 5.0.
 *
 * ## The defect
 *
 * An instance whose settings file is gone starts as a new one, and the first visitor sets it up. Setup writes the settings file first and makes the
 * space `general` afterwards, with its failure only logged. So over an old database it answered `201`, and left an instance without its first space.
 *
 * ## The rule
 *
 * `POST /api/setup/json` asks the collections of `general` before it writes anything:
 *
 * | they | the answer |
 * | --- | --- |
 * | hold a link in a list from before 5.0 | `409`, with the reason and both ways on: the settings file that belongs to this database, or an empty database |
 * | could not be read | `503`, which can be repeated |
 * | hold none | `201`, as ever |
 *
 * A refused setup writes no file, changes no record, and leaves the instance new, so the same request goes through once the cause is gone.
 *
 * Run: `node --test testing/standalone/first-setup-takes-no-database-with-old-link-lists-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MongoNetworkError } from 'mongodb';
import { listenApp } from '../_shared/in-process-app.mjs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-setup-old-lists-'));
const SETTINGS = path.join(root, 'settings');
fs.mkdirSync(SETTINGS);
process.env['CONFIG_PATH'] = path.join(SETTINGS, 'config.json');
process.env['DATA_ROOT'] = path.join(root, 'data');
process.env['SKIP_AUTH_RATE_LIMIT'] = 'true';
const T = { timeout: 120_000 };
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000095';

let db, server;

const call = async (method, url, body) => {
  const res = await fetch(`${server.url}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};
const setUp = () => call('POST', '/api/setup/json', { label: 'A new instance' });
async function heldByGeneral() {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith('general_')).sort();
  return Object.fromEntries(await Promise.all(names.map(async n => [n, await db.collection(n).find({}).toArray()])));
}
/** Run a setup that is refused, and hold that it wrote no file, changed no record and left the instance new. */
async function refused(run) {
  const before = await heldByGeneral();
  const answer = await run();
  assert.notEqual(answer.status, 201, 'setup was completed over the old database');
  assert.deepEqual(fs.readdirSync(SETTINGS), [], 'the refused setup wrote a file');
  assert.deepEqual(await heldByGeneral(), before, 'the refused setup changed a record or made a collection');
  assert.deepEqual((await call('GET', '/api/setup/status')).body, { configured: false });
  return answer;
}

describe('first setup takes no database with old link lists (real MongoDB)', { skip }, () => {
  before(async () => {
    db = (await openTestMongo('setupoldlists')).getDb();
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  for (const collection of ['general_facts', 'general_memories']) {
    it(`a link in an old list of ${collection}: 409 with the reason and both ways on, and nothing is written`, T, async () => {
      await db.collection(collection).insertOne({ _id: 'a-fact', spaceId: 'general', fact: 'a fact', entityIds: [ENTITY], seq: 1 });
      const answer = await refused(setUp);
      assert.equal(answer.status, 409, answer.text);
      assert.match(answer.body.error, /'general'/);
      assert.match(answer.body.error, /before 5\.0/);
      assert.match(answer.body.error, /config\.json that belongs to this database/);
      assert.match(answer.body.error, /empty database/);
      await db.collection(collection).drop();
    });
  }

  it('a store that does not answer the question: 503 without the words of the driver, and nothing is written', T, async () => {
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.findOne;
    let met = 0;
    const answer = await refused(async () => {
      proto.findOne = async function asked(...args) {
        if (this.collectionName.startsWith('general_')) { met += 1; throw new MongoNetworkError('scripted: the connection is gone'); }
        return Reflect.apply(real, this, args);
      };
      try { return await setUp(); } finally { proto.findOne = real; }
    });
    assert.ok(met > 0, 'setup did not ask what the collections of the first space hold');
    assert.equal(answer.status, 503, answer.text);
    assert.doesNotMatch(answer.text, /scripted/);
  });

  it('the same setup goes through once the cause is gone, and its first space is there, marked as converted', T, async () => {
    const answer = await setUp();
    assert.equal(answer.status, 201, answer.text);
    const { spaces } = JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8'));
    assert.deepEqual(spaces.map(s => [s.id, s.builtIn, s.completeLinkage]), [['general', true, true]]);
    assert.deepEqual((await call('GET', '/api/setup/status')).body, { configured: true });
  });
});
