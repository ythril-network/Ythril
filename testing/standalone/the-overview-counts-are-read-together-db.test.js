/**
 * A space's stats and its meta send their counts to the store together, never one after another (bundle-29, Q-106).
 *
 * ## The rule
 *
 * The stats body (`spaceStatsAnswer`: REST stats and MCP `space_stats`) and the meta's `stats` (`spaceMetaAnswer`, through
 * `brain/space-shape.ts`) each count several collections of a space. Each count is one round trip that costs the store a few
 * milliseconds at 40 000 records (bundle-29 probe run1/run2 P5); awaited in turn they cost the sum, sent together they cost about the
 * slowest one. So every count of one answer is in flight before the first of them answers.
 *
 * ## How it is observed
 *
 * By the driver's own command monitoring on the server's client (`monitorCommands=true`): each count is an `aggregate` command on one
 * of the space's collections, and the case reads the most of them outstanding at once. The pool is warmed first (the same read twice),
 * so a connection being opened is not what keeps a count waiting.
 *
 * ## Seen red
 *
 * On 566582714 `spaceStatsAnswer` awaits the files count, then the awaiting-bytes count, then the embed queue, then the four record
 * counts (`space-counts.ts` `recordsOf`) one by one: at most one count is outstanding at any moment.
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

let mongo, client, tmpDir;

/** The most `aggregate` commands on `prefix`'s collections outstanding at once while `fn` runs, and how many were sent. */
async function countsInFlightDuring(prefix, fn) {
  const started = new Map();
  let inFlight = 0; let most = 0; let sent = 0;
  const onStart = (ev) => {
    if (ev.databaseName !== DB || ev.commandName !== 'aggregate' || !String(ev.command.aggregate).startsWith(`${prefix}_`)) return;
    started.set(ev.requestId, true); sent++; inFlight++; most = Math.max(most, inFlight);
  };
  const onEnd = (ev) => { if (started.delete(ev.requestId)) inFlight--; };
  client.on('commandStarted', onStart);
  client.on('commandSucceeded', onEnd);
  client.on('commandFailed', onEnd);
  try { await fn(); } finally {
    client.off('commandStarted', onStart); client.off('commandSucceeded', onEnd); client.off('commandFailed', onEnd);
  }
  return { most, sent };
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
    mongo = await openTestMongo(SUITE, { query: '&monitorCommands=true' });
    client = mongo.getMongo();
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
    const { most, sent } = await countsInFlightDuring(S, async () => { answer = await spaceStatsAnswer(S, [S]); });
    assert.equal(answer.entities, 50, 'the stats did not read the seed, so the case below proves nothing');
    assert.equal(answer.facts, 20);
    assert.ok(sent >= 7, `the stats sent ${sent} counts; the four record counts, files, awaiting bytes and the embed queue are seven`);
    assert.equal(most, sent, `at most ${most} of the ${sent} counts were outstanding at once: they were awaited in turn`);
  });

  it('the meta\'s stats (REST meta, MCP space_meta) have their five counts in flight together', async () => {
    const { spaceMetaAnswer } = await import('../../server/dist/spaces/space-meta-answer.js');
    const { forgetSpaceShape } = await import('../../server/dist/brain/space-shape.js');
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const space = getConfig().spaces.find(s => s.id === M);
    for (let i = 0; i < 2; i++) { forgetSpaceShape(M); await spaceMetaAnswer({ spaceId: M, space, memberIds: [M], resolveRefs: true }); }
    forgetSpaceShape(M);
    let answer;
    const { most } = await countsInFlightDuring(M, async () => {
      answer = await spaceMetaAnswer({ spaceId: M, space, memberIds: [M], resolveRefs: true });
    });
    assert.equal(answer.stats.entities, 50, 'the meta did not read the seed, so the case below proves nothing');
    assert.ok(most >= 5, `at most ${most} counts of the meta were outstanding at once; its five stats counts were awaited in turn`);
  });
});
