/**
 * A space's stats and its meta send their counts to the store together, never one after another (bundle-29, Q-106).
 *
 * ## The rule
 *
 * The stats body (`spaceStatsAnswer`: REST stats and MCP `space_stats`) and the meta's `stats` (`spaceMetaAnswer`, through
 * `brain/space-shape.ts`) each count several collections of a space. Each count is one round trip that costs the store a few
 * milliseconds at 40 000 records (bundle-29 probe run1/run2 P5); awaited in turn they cost the sum, sent together they cost about the
 * slowest one. So every count of one answer is asked before the first of them answers.
 *
 * ## How it is observed
 *
 * On the driver's collection methods the server calls (`countDocuments`, `aggregate`), passed through to the real store unchanged:
 * the case notes how many counts were asked when the first one answered the code. Asked-before-answered is decided by the code's
 * order alone, never by how fast the store answers: an earlier spelling read the wire (command monitoring) and an empty collection
 * answered within the time the driver took to check out the next connection (5 of 7 outstanding at once on the container).
 *
 * ## Seen red
 *
 * On 566582714 `spaceStatsAnswer` awaits the files count, then the awaiting-bytes count, then the embed queue, then the four record
 * counts (`space-counts.ts` `recordsOf`) one by one: at most one count is outstanding at any moment (command monitoring: "at most 1 of
 * the 7 counts were outstanding at once").
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-overview-counts-are-read-together-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const SUITE = 'overview_counts';
const DB = `ythril_harness_${SUITE}`;
const S = 'ovc';
const M = 'ovcmeta';

let mongo, tmpDir;

/**
 * How many counts the code had asked of the driver on `prefix`'s collections when the first of them answered it, and how many it
 * asked in all, while `fn` runs. A count is a `countDocuments` or an `aggregate` call on the server's own collection handles; the
 * calls go through to the real store unchanged, only their start and their answer are noted.
 */
async function countsAskedBeforeFirstAnswer(prefix, fn) {
  const { Collection } = await import('mongodb');
  const original = { countDocuments: Collection.prototype.countDocuments, aggregate: Collection.prototype.aggregate };
  let asked = 0; let askedAtFirstAnswer = null;
  const answered = () => { if (askedAtFirstAnswer === null) askedAtFirstAnswer = asked; };
  const ours = (coll) => coll.dbName === DB && coll.collectionName.startsWith(`${prefix}_`);
  Collection.prototype.countDocuments = function countDocuments(...args) {
    if (!ours(this)) return original.countDocuments.apply(this, args);
    asked++;
    return original.countDocuments.apply(this, args).finally(answered);
  };
  Collection.prototype.aggregate = function aggregate(...args) {
    const cursor = original.aggregate.apply(this, args);
    if (!ours(this) || new Error().stack.includes('countDocuments')) return cursor;
    asked++;
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = () => toArray().finally(answered);
    return cursor;
  };
  try { await fn(); } finally {
    Collection.prototype.countDocuments = original.countDocuments;
    Collection.prototype.aggregate = original.aggregate;
  }
  return { askedAtFirstAnswer, asked };
}

describe('the overview counts are read together', { skip }, () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-overview-counts-'));
    process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
    process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'ovc', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [S, M].map(id => ({ id, label: id, folders: [], completeLinkage: true })),
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo(SUITE);
    (await import('../../server/dist/config/loader.js')).loadConfig();
    for (const space of [S, M]) {
      for (const part of ['facts', 'entities', 'edges', 'chrono', 'files', 'embed_jobs']) await mongo.getDb().createCollection(`${space}_${part}`).catch(() => {});
      await mongo.col(`${space}_entities`).insertMany(Array.from({ length: 50 }, (_, i) => ({ _id: `e${i}`, spaceId: space, name: `e${i}`, type: 'thing' })));
      await mongo.col(`${space}_facts`).insertMany(Array.from({ length: 20 }, (_, i) => ({ _id: `f${i}`, spaceId: space, fact: `fact ${i}` })));
    }
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('the stats body (REST stats, MCP space_stats) has every count in flight before the first answers', async () => {
    const { spaceStatsAnswer } = await import('../../server/dist/spaces/space-meta-answer.js');
    for (let i = 0; i < 2; i++) await spaceStatsAnswer(S, [S]); // warm the pool
    let answer;
    const { askedAtFirstAnswer, asked } = await countsAskedBeforeFirstAnswer(S, async () => { answer = await spaceStatsAnswer(S, [S]); });
    assert.equal(answer.entities, 50, 'the stats did not read the seed, so the case below proves nothing');
    assert.equal(answer.facts, 20);
    assert.ok(asked >= 7, `the stats asked ${asked} counts; the four record counts, files, awaiting bytes and the embed queue are seven`);
    assert.equal(askedAtFirstAnswer, asked, `${askedAtFirstAnswer} of the ${asked} counts were asked before the first answered: they were awaited in turn`);
  });

  it('the meta\'s stats (REST meta, MCP space_meta) have their five counts in flight together', async () => {
    const { spaceMetaAnswer } = await import('../../server/dist/spaces/space-meta-answer.js');
    const { forgetSpaceShape } = await import('../../server/dist/brain/space-shape.js');
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const space = getConfig().spaces.find(s => s.id === M);
    for (let i = 0; i < 2; i++) { forgetSpaceShape(M); await spaceMetaAnswer({ spaceId: M, space, memberIds: [M], resolveRefs: true }); }
    forgetSpaceShape(M);
    let answer;
    const { askedAtFirstAnswer } = await countsAskedBeforeFirstAnswer(M, async () => {
      answer = await spaceMetaAnswer({ spaceId: M, space, memberIds: [M], resolveRefs: true });
    });
    assert.equal(answer.stats.entities, 50, 'the meta did not read the seed, so the case below proves nothing');
    assert.ok(askedAtFirstAnswer >= 5, `${askedAtFirstAnswer} counts of the meta were asked before the first answered; its five stats counts were awaited in turn`);
  });
});
