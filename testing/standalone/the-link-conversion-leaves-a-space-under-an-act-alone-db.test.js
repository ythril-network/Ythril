/**
 * Database-level test: `npm run links:convert` writes nothing into a space while an act of it stands, and says which space it left out.
 *
 * ## The rule
 *
 * A restore, an import, a wipe and the other space acts own the data of their space until they end, so every writer of a space asks the
 * write gate first (`spaces/space-write-gate.ts`). The conversion runs in a process of its own beside the server, so it asks the gate from
 * the config FILE as it is at that moment: the server registers an act there, and the script never sees the server's memory.
 *
 * - A space under an act gets no link and no mark, and the run names it with the act as the reason. The other spaces are converted.
 * - An act that is registered while the space is being walked keeps the mark away too.
 * - A space that is converted already has nothing to convert, so an act on it is no failure of the run.
 * - The act itself stays in the config file.
 *
 * Run: `npm run test:up` first, then  node --test testing/standalone/the-link-conversion-leaves-a-space-under-an-act-alone-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { actEntry } from './_space-act-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-convert-under-act-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
// The loader reads CONFIG_PATH when it is first imported: set before any import below.
process.env['CONFIG_PATH'] = CONFIG_PATH;

const HELD = 'convheld';
const FREE = 'convfree';
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000513';
const T = { timeout: 60_000 };

let mongo; let loader; let conversion; let proto; let bulkWrite;

const onDisk = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const writeDisk = (config) => fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 });
/** What the server does in its own process: the act stands in the file, and this process was not told. */
function registeredByTheServer(kind) {
  const act = actEntry({ kind, localId: HELD });
  writeDisk({ ...onDisk(), pendingSpaceActs: [act] });
  return act;
}
const linkCount = (id) => mongo.getDb().collection(`${id}_links`).countDocuments({});
const markedOnDisk = (id) => onDisk().spaces.find(s => s.id === id).completeLinkage === true;

describe('the link conversion leaves a space under an act alone (real MongoDB)', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('convertunderact');
    writeDisk({ instanceId: 'convert-under-act', instanceLabel: 'test', tokens: [], networks: [], spaces: [] });
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    conversion = await import('../../server/dist/brain/links-conversion.js');
    proto = Object.getPrototypeOf(mongo.col('probe'));
    bulkWrite = proto.bulkWrite;
  });

  after(async () => {
    if (proto) proto.bulkWrite = bulkWrite;
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  beforeEach(async () => {
    proto.bulkWrite = bulkWrite;
    const db = mongo.getDb();
    for (const id of [HELD, FREE]) {
      for (const c of ['entities', 'facts', 'links']) await db.collection(`${id}_${c}`).deleteMany({});
      await db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', tags: [], seq: 1 });
      await db.collection(`${id}_facts`).insertOne({
        _id: `${id}-fact`, spaceId: id, fact: 'a fact', type: '', tags: [], entityIds: [ENTITY],
        author: { instanceId: 'convert-under-act', instanceLabel: 'test' }, seq: 2,
      });
    }
    writeDisk({
      instanceId: 'convert-under-act', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [HELD, FREE].map(id => ({ id, label: id, folders: [] })),
    });
    loader.loadConfig();
  });

  it('control: without an act both spaces are converted and marked', T, async () => {
    const { failedSpaces } = await conversion.convertAllLinks();
    assert.deepEqual(failedSpaces, []);
    for (const id of [HELD, FREE]) assert.deepEqual([await linkCount(id), markedOnDisk(id)], [1, true], id);
  });

  for (const kind of ['restore', 'import', 'wipe']) {
    it(`a space whose ${kind} stands gets no link and no mark, is named with the reason, and the other space is converted`, T, async () => {
      const act = registeredByTheServer(kind);
      const { reports, failedSpaces } = await conversion.convertAllLinks();
      assert.deepEqual([await linkCount(HELD), markedOnDisk(HELD)], [0, false]);
      assert.deepEqual([await linkCount(FREE), markedOnDisk(FREE)], [1, true]);
      assert.deepEqual(failedSpaces.map(f => f.spaceId), [HELD]);
      assert.match(failedSpaces[0].reason, /takes no writes while/);
      assert.deepEqual(reports.map(r => r.spaceId), [FREE]);
      assert.deepEqual(onDisk().pendingSpaceActs?.map(e => e.id), [act.id], 'the act was lost from the config file');
    });
  }

  it('an act that is registered while the space is walked keeps the mark away', T, async () => {
    let act;
    proto.bulkWrite = function registerThenWrite(...args) {
      if (this.collectionName === `${HELD}_links`) act ??= registeredByTheServer('restore');
      return bulkWrite.apply(this, args);
    };
    const { failedSpaces } = await conversion.convertAllLinks();
    assert.ok(act, 'fixture check: no link was written, so no act was registered');
    assert.equal(markedOnDisk(HELD), false, 'the space was marked under its act');
    assert.equal(markedOnDisk(FREE), true);
    assert.deepEqual(failedSpaces.map(f => f.spaceId), [HELD]);
    assert.deepEqual(onDisk().pendingSpaceActs?.map(e => e.id), [act.id], 'the act was lost from the config file');
  });

  it('a space that is converted already is no failure while its act stands, and gets no link', T, async () => {
    writeDisk({ ...onDisk(), spaces: onDisk().spaces.map(s => (s.id === HELD ? { ...s, completeLinkage: true } : s)) });
    loader.loadConfig();
    registeredByTheServer('restore');
    const { reports, failedSpaces } = await conversion.convertAllLinks();
    assert.deepEqual(failedSpaces, []);
    assert.deepEqual(reports.map(r => r.spaceId), [FREE]);
    assert.equal(await linkCount(HELD), 0);
  });

  it('the run over one named space is refused under its act, with the reason', T, async () => {
    registeredByTheServer('restore');
    await assert.rejects(conversion.convertSpaceLinks(HELD), /takes no writes while/);
    assert.equal(await linkCount(HELD), 0);
  });
});
