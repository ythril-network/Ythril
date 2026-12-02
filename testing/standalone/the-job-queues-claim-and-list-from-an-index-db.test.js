/**
 * The media claim takes the oldest claimable job with no in-memory sort, and the embed-job listing is index-served (bundle-29, Q-104).
 *
 * ## The finding this holds
 *
 * `claimNextJob` asked one query, `status: pending` and an `$or` over a missing, a null and a due `claimableAfter`, sorted by `createdAt`:
 * no index range serves that `$or` in age order, so every claim of every space sorted every pending job in memory (probe run4: FETCH >
 * SORT > OR, 600 keys). The embed claim had already moved to two passes, a fresh one (`claimableAfter: null`, which the index orders) and a
 * due one. `listEmbedJobs` read the whole collection and sorted it by `updatedAt` (run4: SORT > COLLSCAN, 40 000 documents).
 *
 * ## What it drives
 *
 * The product's own functions, never a copy of their queries: the claims and the listings run for real with the profiler on, and each
 * profiled command is read back (`hasSortStage`, `planSummary`, documents examined). The indexes are the declaration's, built by the
 * server's own builder.
 *
 * - The media claim: 1 800 completed jobs, and 60 pending ones in three kinds (never tried with no field, never tried with `null`, due) plus
 *   20 whose retry is in the future. The claims come back fresh first, each kind in age order, then the due ones in age order; the future
 *   ones never. No fresh claim sorts in memory. A due claim may sort the due set alone (its range is not the index order), named so.
 * - The embed listing: 3 000 jobs over the three statuses; the first page, and the failed page, newest `updatedAt` first, with no blocking
 *   sort and at most a page (plus one per status merged) of documents examined.
 *
 * ## Seen red
 *
 * On 6a666efc4: every media claim has a blocking sort (the `$or` plan) and no claim is a fresh pass; the listings sort in memory over
 * a collection scan.
 *
 * Run: node --test testing/standalone/the-job-queues-claim-and-list-from-an-index-db.test.js (a prior `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b29-job-plans-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

const SPACE = 'b29jobs';
const PAGE = 50;
let mongo, media, embed, indexes, spaceColl, names;
const iso = (i) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();

/** Run `fn` with the profiler on, and answer the profiled commands on `ns` that `pick` selects. */
async function profiled(collName, pick, fn) {
  const db = mongo.getDb();
  await db.collection('system.profile').drop().catch(() => {});
  await db.command({ profile: 2 });
  let value;
  try { value = await fn(); } finally { await db.command({ profile: 0 }); }
  const entries = await db.collection('system.profile').find({ ns: `${db.databaseName}.${collName}` }).toArray();
  return { value, entries: entries.filter(pick) };
}

before(async () => {
  if (skip) return;
  fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ spaces: [{ id: SPACE, label: 'J' }], networks: [], tokens: [] }, null, 2));
  mongo = await openTestMongo('b29jobplans');
  (await import('../../server/dist/config/loader.js')).loadConfig();
  media = await import('../../server/dist/files/media/job-queue.js');
  embed = await import('../../server/dist/brain/embed-queue.js');
  names = await import('../../server/dist/brain/embed-job-names.js');
  indexes = await import('../../server/dist/spaces/space-indexes.js');
  spaceColl = await import('../../server/dist/db/space-collection.js');
  for (const part of ['mediaJobs', 'embedJobs']) {
    const { failed } = await indexes.buildSpaceIndexUnits(SPACE, indexes.SPACE_INDEXES.filter(ix => ix.part === part));
    assert.deepEqual(failed, [], `the declared ${part} indexes did not build`);
  }
});
after(async () => {
  try { await mongo?.getDb().command({ profile: 0 }); } catch { /* best effort */ }
  await closeTestMongo();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('the job queues claim and list from an index (Q-104)', { skip }, () => {
  it('(c) the media claim takes fresh jobs oldest first, then due ones, with no in-memory sort on a fresh claim', async () => {
    const collName = spaceColl.spaceCollection(SPACE, 'mediaJobs');
    const job = (id, i, over) => ({
      _id: id, spaceId: SPACE, filePath: id, mimeType: 'application/pdf', mediaType: 'text', attempts: 0, maxAttempts: 3,
      lastError: null, claimedAt: null, progressAt: iso(i), createdAt: iso(i), updatedAt: iso(i), ...over,
    });
    const docs = [];
    for (let i = 0; i < 1800; i++) docs.push(job(`done-${i}.pdf`, i, { status: 'complete', claimableAfter: null }));
    // Ages interleave the kinds, so an order by age alone mixes them: kind k of job n is created at 3n + k.
    for (let n = 0; n < 20; n++) {
      docs.push(job(`nofield-${n}.pdf`, 5000 + 3 * n, { status: 'pending' }));
      docs.push(job(`null-${n}.pdf`, 5000 + 3 * n + 1, { status: 'pending', claimableAfter: null }));
      docs.push(job(`due-${n}.pdf`, 5000 + 3 * n + 2, { status: 'pending', claimableAfter: iso(10) }));
      docs.push(job(`later-${n}.pdf`, 4000 + n, { status: 'pending', claimableAfter: '2999-01-01T00:00:00.000Z' }));
    }
    await mongo.getDb().collection(collName).insertMany(docs);

    const { value: claimed, entries } = await profiled(collName, e => e.command?.findAndModify, async () => {
      const order = [];
      for (let i = 0; i < 70; i++) {
        media.markSpaceMayHaveWork(SPACE);
        const j = await media.claimNextJob([SPACE]);
        if (!j) break;
        order.push(j._id);
      }
      return order;
    });

    const fresh = docs.filter(x => x.status === 'pending' && !(x.claimableAfter > ''));
    const due = docs.filter(x => x._id.startsWith('due-'));
    const byAge = (a, b) => a.createdAt.localeCompare(b.createdAt);
    assert.deepEqual(claimed, [...fresh.sort(byAge), ...due.sort(byAge)].map(x => x._id),
      'the claims are not every never-tried job oldest first, then every due job oldest first (and never a job whose retry is in the future)');

    const freshClaims = entries.filter(e => Object.prototype.hasOwnProperty.call(e.command.query ?? {}, 'claimableAfter') && e.command.query.claimableAfter === null);
    assert.ok(freshClaims.length >= fresh.length, `${freshClaims.length} fresh-pass claims profiled for ${fresh.length} fresh jobs: the claim is not a fresh pass (${JSON.stringify(entries[0]?.command?.query)})`);
    const sorted = freshClaims.filter(e => e.hasSortStage);
    assert.deepEqual(sorted.map(e => e.planSummary), [], 'a fresh claim sorted in memory: the index does not order it');
    for (const e of freshClaims) assert.match(e.planSummary ?? '', /IXSCAN/, `a fresh claim is not an index scan: ${e.planSummary}`);
    // The named reason: a due claim reads a range of `claimableAfter`, which is not the index order, and sorts the due set alone.
    for (const e of entries.filter(x => !freshClaims.includes(x))) {
      assert.ok((e.docsExamined ?? 0) <= due.length + 20 + 1, `a due claim examined ${e.docsExamined} documents, more than the pending ones with a retry`);
    }
  });

  it('(c) the embed-job listing is index-served: newest first, no blocking sort, about a page of documents', async () => {
    const collName = spaceColl.spaceCollection(SPACE, 'embedJobs');
    const statuses = names.EMBED_JOB_STATUSES;
    const docs = Array.from({ length: 3000 }, (_, i) => ({
      _id: `fact:j${i}`, spaceId: SPACE, recordType: 'fact', recordId: `j${i}`, status: statuses[i % statuses.length], priority: i % 3,
      attempts: 0, claimableAfter: null, createdAt: iso(i), updatedAt: iso((i * 7919) % 3000), progressAt: iso(i),
    }));
    await mongo.getDb().collection(collName).insertMany(docs);
    const asks = [{}, { status: 'failed' }];
    const { value: pages, entries } = await profiled(collName, e => e.command?.find, () => Promise.all(asks.map(a => embed.listEmbedJobs(SPACE, { ...a, limit: PAGE }))));
    const newest = (rows) => rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, PAGE).map(x => x._id);
    assert.deepEqual(pages[0].map(x => x._id), newest([...docs]), 'the listing is not the newest jobs first');
    assert.deepEqual(pages[1].map(x => x._id), newest(docs.filter(x => x.status === 'failed')), 'the failed listing is not the newest failed jobs first');
    assert.equal(entries.length, asks.length, `the profiler saw ${entries.length} listing reads`);
    const findings = entries.flatMap(e => [
      ...(e.hasSortStage ? [`${JSON.stringify(e.command.filter)}: a blocking sort`] : []),
      ...(!/IXSCAN/.test(e.planSummary ?? '') ? [`${JSON.stringify(e.command.filter)}: ${e.planSummary}`] : []),
      ...((e.docsExamined ?? Infinity) > PAGE + statuses.length ? [`${JSON.stringify(e.command.filter)}: ${e.docsExamined} documents examined`] : []),
    ]);
    assert.deepEqual(findings, [], 'the embed-job listing is not served by an index');
  });
});
