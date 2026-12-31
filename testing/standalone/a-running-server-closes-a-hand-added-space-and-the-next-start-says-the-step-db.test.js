/**
 * The way of an administrator who adds a space with links from before 5.0 to the settings file of a running server, on the real entry process.
 *
 * ## The rule
 *
 * The running server finds the edit by itself, does not serve the space, and says so in its log with a step that is true: stop it and start this
 * version again. It does not name a start of an older version, because the row carries the mark that a hand copied into it, and such a start would
 * take the space for converted and clear its links. The start that follows takes the mark off, ends, and names the right step in its last line.
 *
 * Two starts are paid for because only a process with its own watcher and its own end can break this; what the reload does in detail is asked with
 * the app in the test's own process (`a-space-added-by-hand-is-closed-until-it-was-asked-db`).
 *
 * Requires a prior `npm run build` in server/. Skips when no harness Mongo is reachable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeTestMongo, mongoSkipReason, openTestMongo } from './_mongo-harness.mjs';
import { LISTENS, START_MS, startServer } from './_server-start.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SUITE = 'handaddedrun';
const OLD = 'brought-by-hand';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-hand-added-'));
const CONFIG = path.join(root, 'config.json');
process.env['CONFIG_PATH'] = CONFIG;
process.env['DATA_ROOT'] = path.join(root, 'data');

const file = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const rowOf = (id) => file().spaces.find(s => s.id === id);
let db;
const records = async () => [await db.collection(`${OLD}_facts`).find({}).toArray(), await db.collection(`${OLD}_entities`).find({}).toArray()];

describe('a space with old links added to the settings file of a running server', { skip }, () => {
  before(async () => {
    db = (await openTestMongo(SUITE)).getDb();
    await db.collection(`${OLD}_facts`).insertOne({ _id: 'f-1', spaceId: OLD, fact: 'a fact with a link', entityIds: ['e-1'], seq: 1 });
    await db.collection(`${OLD}_entities`).insertOne({ _id: 'e-1', spaceId: OLD, name: 'E', type: 'thing', seq: 2 });
    fs.writeFileSync(CONFIG, JSON.stringify({
      instanceId: 'hand-added-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [], completeLinkage: true }],
    }, null, 2), { mode: 0o600 });
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is not served, is named in the log with a true step, and stops the next start with its links untouched', { timeout: 3 * START_MS }, async () => {
    const before = await records();
    const running = await startServer({ root, suite: SUITE });
    let said;
    try {
      assert.ok(running.listened(), running.said().slice(-1500));
      const edited = file();
      edited.spaces.push({ id: OLD, label: OLD, folders: [], completeLinkage: true, meta: { suppressEmbeddings: true } });
      fs.writeFileSync(CONFIG, JSON.stringify(edited, null, 2), { mode: 0o600 });
      const line = () => running.said().split('\n').find(l => l.includes('[ERROR]') && l.includes(`'${OLD}'`) && l.includes('before 5.0'));
      await waitFor(() => line() !== undefined, START_MS, 100, () => running.said().slice(-1500), { what: 'the running server to say why it does not serve the space' });
      said = line();
      assert.equal(running.child.exitCode, null, 'the running server ended over an edit of its settings file');
    } finally { await running.stop(); }
    assert.match(said, /start this version again/, `the line names no step: ${said}`);
    // The version alone: a log line begins with its time, and 07:21:46.517 holds "6.5" too.
    assert.doesNotMatch(said, /(?<![\d.])6\.5(?!\d)/, `the line names a start that would clear the links: ${said}`);
    assert.deepEqual(await records(), before, 'the running server changed records of the space');
    assert.ok(rowOf(OLD), 'the row is not in the settings file any more');

    const next = await startServer({ root, suite: SUITE });
    try {
      assert.ok(!next.said().includes(LISTENS), 'the next start serves the space');
      assert.equal(next.child.exitCode, 1, next.said().slice(-1500));
      assert.ok(next.lastLine().includes(OLD), next.lastLine());
      assert.match(next.lastLine(), /6\.5/, `the last line does not say the step: ${next.lastLine()}`);
      assert.notEqual(rowOf(OLD).completeLinkage, true, 'the mark that a hand wrote still stands, so the named start would clear the links');
      assert.deepEqual(await records(), before, 'the next start changed records of the space');
    } finally { await next.stop(); }
  });
});
