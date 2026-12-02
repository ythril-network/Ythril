/**
 * A personal view's merge orders rows tied on the chosen field exactly as the store orders them, so a skip-paged view neither skips nor
 * repeats a row (bundle-29, Q-104 review, finding 3).
 *
 * ## The rule
 *
 * A chosen sort is `{ field, pos, _id }` in one direction (`toMongoSort`), and a view merges its members' windows with `compareBySort` of
 * that same sort. The store sorts a row WITHOUT `pos` as null, below every position: first when ascending, last when descending. A row
 * lacks `pos` while a position carry is still running over a space. The comparator put a missing key last in either direction, which is
 * right for the FIRST key (`queryBrain` reads an ascending sort in two segments to put the records without the field last, Q-997) and
 * wrong for the tiebreak keys: ascending, each member's window held the tied row without `pos` first and the merge put it last, so the
 * windows were not in comparator order and a page cut across them skipped one row and repeated another.
 *
 *  1. over two members whose tied rows lack `pos` in places, the view's pages, stitched, are the order of ALL the rows read from one
 *     collection by the store (the oracle), ascending and descending, with a page size that cuts across the tie;
 *  2. no row is repeated or missing in them.
 *
 * ## Seen red
 *
 * On 651b6f635 the ascending pages put the rows without `pos` after their tied rows with one, against the store's order.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-view-merge-orders-a-tie-as-the-store-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const [A, B, ALL] = ['tiea', 'tieb', 'tieall'];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-view-tie-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;

// Every row is tied on `name`. Positions interleave across the two members, and some rows have none (a position carry still running).
const ROWS = {
  [A]: [['a1', 40], ['a2', undefined], ['a3', 20], ['a4', 60], ['a5', undefined]],
  [B]: [['b1', 30], ['b2', 50], ['b3', undefined], ['b4', 10], ['b5', 70]],
};
const PAGE = 3;

let mongo, query, page, merge;

describe('a view merge orders a tie as the store does', { skip }, () => {
  before(async () => {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ spaces: [A, B, ALL].map(id => ({ id, label: id })), networks: [], tokens: [] }, null, 2));
    mongo = await openTestMongo('viewtie');
    (await import('../../server/dist/config/loader.js')).loadConfig();
    query = await import('../../server/dist/brain/query.js');
    ({ pageAcrossMembers: page } = await import('../../server/dist/spaces/page-across-members.js'));
    merge = await import('../../server/dist/brain/projection.js');
    for (const space of [A, B]) {
      const docs = ROWS[space].map(([id, pos]) => ({
        _id: id, spaceId: space, name: 'same', type: 'thing', seq: 5, posAtSeq: 5, writtenHere: true, description: id,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...(pos === undefined ? {} : { pos }),
      }));
      await mongo.col(`${space}_entities`).insertMany(docs);
      await mongo.col(`${ALL}_entities`).insertMany(docs.map(d => ({ ...d, spaceId: ALL })));
    }
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  for (const dir of [1, -1]) {
    it(`pages of a view tied on the field, ${dir === 1 ? 'ascending' : 'descending'}, are the store's order of every row: none skipped, none repeated`, async () => {
      const sort = { name: dir, pos: dir, _id: dir };
      const read = merge.projectionForOrderedMerge({ name: 1 }, Object.keys(sort));
      const oracle = (await query.queryBrain(ALL, 'entities', {}, read.read, 100, 5000, 0, sort)).map(r => r._id);
      assert.equal(oracle.length, 10, 'fixture: the oracle read is not every row');
      const stitched = [];
      for (let skipRows = 0; skipRows < oracle.length; skipRows += PAGE) {
        const got = await page({
          members: [A, B], limit: PAGE, skip: skipRows, ceiling: 1000, compare: query.compareBySort(sort),
          readMember: (member, lim, sk) => query.queryBrain(member, 'entities', {}, read.read, lim, 5000, sk, sort),
        });
        assert.ok(got.ok, JSON.stringify(got));
        stitched.push(...got.rows.map(r => r._id));
      }
      assert.deepEqual(stitched, oracle, `the view's pages are not the store's order (page of ${PAGE}, dir ${dir})`);
      assert.equal(new Set(stitched).size, oracle.length, 'a row was repeated in the pages');
    });
  }
});
