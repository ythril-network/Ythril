/**
 * No run of `links:convert` converts a space whose older facts have to be merged first: not for one named space, and not for a marked one.
 *
 * ## The rule
 *
 * A list that names a fact lying only under the collection name from before 5.0 waits for the merge of the two collections. A conversion would
 * write a link that leads nowhere, and after it no start asks for the merge any more. So the run names the space and the merge, exits 1, writes no
 * link record, leaves the list and the mark as they were and gives no file record a `seq`. Once the fact is in the space's facts, the same command
 * converts it.
 *
 * Run: `node --test testing/standalone/the-link-script-waits-for-the-merge-of-older-facts-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { runScript } from './_run-script.mjs';
import { REPO_ROOT } from './_sources.mjs';

const skip = await mongoSkipReason();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-script-older-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'convert-links.mjs');
const FACT = 'ffffffff-0000-4000-8000-000000000072';

let mongo;
const configure = (spaces) => fs.writeFileSync(CONFIG_PATH, JSON.stringify({
  instanceId: 'script-older', instanceLabel: 'test', tokens: [], networks: [],
  spaces: Object.entries(spaces).map(([id, marked]) => ({ id, label: id, folders: [], ...(marked ? { completeLinkage: true } : {}) })),
}), { mode: 0o600 });
const isMarked = (id) => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).spaces.find(s => s.id === id).completeLinkage === true;
const run = (args = []) => runScript(SCRIPT, args, { env: { CONFIG_PATH } });

/** A space with a chrono entry that lists `FACT`, the fact in the older collection only, and a file record without a `seq`. */
async function seed(id) {
  const db = mongo.getDb();
  await db.collection(`${id}_memories`).insertOne({ _id: FACT, spaceId: id, fact: 'older', seq: 1 });
  await db.collection(`${id}_chrono`).insertOne({ _id: `${id}-c`, spaceId: id, title: 'an entry', memoryIds: [FACT], seq: 2 });
  await db.collection(`${id}_files`).insertOne({ _id: `${id}/a.md`, spaceId: id, path: `${id}/a.md`, tags: [] });
}
const state = async (id) => {
  const db = mongo.getDb();
  return {
    links: await db.collection(`${id}_links`).countDocuments({}),
    listed: (await db.collection(`${id}_chrono`).findOne({ _id: `${id}-c` })).memoryIds,
    seq: (await db.collection(`${id}_files`).findOne({ _id: `${id}/a.md` })).seq,
    marked: isMarked(id),
  };
};
/** The merge, as far as this space needs it: the fact is in the space's facts as well. */
const merge = (id) => mongo.getDb().collection(`${id}_facts`).insertOne({ _id: FACT, spaceId: id, fact: 'older', seq: 1 });

describe('links:convert waits for the merge of the older facts (real MongoDB)', { skip }, () => {
  before(async () => { mongo = await openTestMongo('scriptolder'); });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function refuses(result, id) {
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, new RegExp(`${id}: FAILED \\(.*${id}_memories.*[Mm]erge`), result.out);
  }

  for (const marked of [true, false]) {
    const what = marked ? 'a marked space' : 'an unmarked space';
    it(`links:convert <space>, ${what}: refused and left as it was, converted after the merge`, async () => {
      const id = marked ? 'named-marked' : 'named-unmarked';
      await seed(id);
      configure({ [id]: marked });
      refuses(run([id]), id);
      assert.deepEqual(await state(id), { links: 0, listed: [FACT], seq: undefined, marked });
      await merge(id);
      const after = run([id]);
      assert.equal(after.status, 0, after.out);
      const now = await state(id);
      assert.deepEqual([now.links, now.marked, typeof now.seq], [1, marked, 'number'], after.out);
    });

    it(`links:convert over all spaces, ${what}: refused and left as it was, converted and marked after the merge`, async () => {
      const id = marked ? 'all-marked' : 'all-unmarked';
      await seed(id);
      configure({ [id]: marked });
      refuses(run(), id);
      assert.deepEqual(await state(id), { links: 0, listed: [FACT], seq: undefined, marked });
      await merge(id);
      const after = run();
      assert.equal(after.status, 0, after.out);
      const now = await state(id);
      assert.deepEqual([now.links, now.marked, typeof now.seq], [1, true, 'number'], after.out);
    });
  }

  it('control: a marked space with nothing to merge is converted, by name and over all spaces', async () => {
    const id = 'marked-nothing-to-merge';
    await seed(id);
    await merge(id);
    configure({ [id]: true });
    for (const args of [[id], []]) {
      const r = run(args);
      assert.equal(r.status, 0, r.out);
    }
    assert.equal((await state(id)).links, 1);
  });
});
