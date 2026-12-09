/**
 * The status of a running conversion reports one total at every read: what is done plus what is left is the number of records of the type, on the
 * act, the REST route and the MCP tool alike (Q-945).
 *
 * ## What it prevents
 *
 * `schemaConvertStatus` added the tally the run stores once per page (`counts`, written with the page's cursor) to a count of the records not
 * yet done that it made live in the store. A page writes its records one at a time and its tally after the last of them, so a read between the
 * two saw the page's records gone from the count and not yet in the tally: a type of 150 records read "0 of 114" in one place and "50 left" in
 * another until the tally caught up, and a user watching the run saw a total that jumped.
 *
 * ## What holds (150 records of one type, two pages of 100; the run is held inside a page by the test's `onRewrite`, so each read is of a state
 * that does not move)
 *
 * - at the 60th rewrite (59 written and, since D1, tallied as they landed), at the 100th (the last of the page), at the 150th (the last of the
 *   type, the first page's cursor saved) and just after the first page's tally, done plus left is 150;
 * - the act, `GET /api/spaces/:id/schema-convert` and MCP `space_schema_conversion` answer the same body, read as act, route, tool, act again so
 *   the comparison is made against a state that did not move;
 * - the finished run says 150 done and nothing left.
 *
 * Seen red on 18e7c0e88: at the 60th rewrite the status read 0 done and 91 left.
 *
 * Run: node --test testing/standalone/a-running-conversion-reports-one-total-db.test.js (test Mongo, after `npm run build`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor, CONVERT_META } from './_schema-convert.mjs';
import { openMountedDoor } from './_mounted-door.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'one-total';
const RECORDS = 150;
/** A fingerprint no schema has: every seeded record is behind and is converted. */
const OLD_FP = 'd'.repeat(64);
const RENAME = { op: 'renameProperty', kind: 'entity', type: 'person', from: 'nick', to: 'alias' };
const PERSON = [{ kind: 'entity', type: 'person' }];
/** The schema the conversion leads to: `nick` is gone, `alias` is declared. */
const AFTER = structuredClone(CONVERT_META);
AFTER.typeSchemas.entity.person.propertySchemas = { age: { type: 'number' }, alias: { type: 'string' } };

const doneOf = (counts) => counts.stamped + counts.rewritten + counts.unconverted + counts.moved;

describe('a running conversion reports one total at every read (real MongoDB)', { skip }, () => {
  let door, run, mounted, admin;
  /** The holds the run waits at: by the number of the rewrite it is about to make, or by `page<N>` after the Nth page's tally. */
  const holds = new Map();
  let rewrites = 0;
  let pages = 0;

  before(async () => {
    door = await openConvertDoor({ name: 'q945total', spaces: [S], metaOf: () => AFTER });
    run = await door.runModule();
    mounted = await openMountedDoor();
    admin = await mounted.mint('q945-admin', 'admin');
    await door.seed(S, 'entities', Array.from({ length: RECORDS }, (_, i) => (
      { _id: `p${String(i).padStart(3, '0')}`, name: `P${i}`, type: 'person', properties: { nick: `n${i}` }, schemaFingerprint: OLD_FP })));
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await mounted?.close(); await door?.close(); });

  const hold = (key) => {
    const h = { reached: false };
    h.gate = new Promise(r => { h.release = r; });
    holds.set(key, h);
  };
  const waitAt = async (key) => { const h = holds.get(key); if (h) { h.reached = true; await h.gate; } };
  /** At the hold `key`: read the status through every door, hand it to `check`, then let the run go on. */
  async function readAt(key, check) {
    await waitForValue(() => holds.get(key).reached || null, 30_000, 25, undefined, { what: `the run to reach ${key}` });
    try { await check(); } finally { holds.get(key).release(); }
  }
  const restPath = `/api/spaces/${S}/schema-convert`;
  /** The status as act, route, tool, act again: the first and last agree, so the doors were compared with a state that did not move. */
  async function readEveryDoor(what) {
    const first = await run.schemaConvertStatus(S);
    const route = await mounted.rest(admin.key, 'GET', restPath);
    const tool = await mounted.mcp(admin.key, 'space_schema_conversion', { space: S });
    const last = await run.schemaConvertStatus(S);
    assert.deepEqual(last, first, `${what}: the status moved between two reads of a held run`);
    assert.equal(route.status, 200, `${what}: ${JSON.stringify(route)}`);
    assert.deepEqual(route.body, JSON.parse(JSON.stringify(first)), `${what}: the route answers otherwise than the act`);
    assert.deepEqual([tool.isError, tool.body], [false, JSON.parse(JSON.stringify(first))], `${what}: the tool answers otherwise than the act`);
    return first;
  }
  const assertOneTotal = (status, what) => {
    assert.equal(status.state, 'running', `${what}: ${JSON.stringify(status)}`);
    assert.equal(typeof status.left, 'number', `${what}: the count of what is left did not finish: ${JSON.stringify(status)}`);
    assert.equal(doneOf(status.counts) + status.left, RECORDS,
      `${what}: ${doneOf(status.counts)} done and ${status.left} left are ${doneOf(status.counts) + status.left} records of a type of ${RECORDS}`);
  };

  it('done plus left is the type\'s record count inside a page, between a page and its tally, and after it', async () => {
    assert.ok(run.SCHEMA_CONVERT_PAGE_SIZE < RECORDS && RECORDS <= 2 * run.SCHEMA_CONVERT_PAGE_SIZE, 'the fixture is two pages of the run');
    const last = run.SCHEMA_CONVERT_PAGE_SIZE;
    const mid = 60;
    for (const key of [mid, last, RECORDS, 'page1']) hold(key);
    const started = await run.startSchemaConvertRun({ spaceId: S, types: PERSON, steps: [RENAME], source: { kind: 'write' } }, {
      onRewrite: async () => { rewrites += 1; await waitAt(rewrites); },
      afterPage: async () => { pages += 1; await waitAt(`page${pages}`); },
    });
    assert.equal(started.ok, true, JSON.stringify(started));

    await readAt(mid, async () => {
      const status = await readEveryDoor(`inside the first page, ${mid - 1} written`);
      // D1: a record that landed is in the tally as it landed, so a page a stop cuts is never short in it.
      assert.deepEqual(status.counts, { stamped: 0, rewritten: mid - 1, unconverted: 0, moved: 0, edgesRestamped: 0 }, 'a record is tallied as it lands');
      assertOneTotal(status, `inside the first page, ${mid - 1} written and tallied as they landed`);
    });
    await readAt(last, async () => assertOneTotal(await readEveryDoor('at the last record of the first page'), 'at the last record of the first page'));
    await readAt('page1', async () => {
      const status = await readEveryDoor('between the first page and the second');
      assert.equal(doneOf(status.counts), last, 'the first page is tallied');
      assertOneTotal(status, 'just after the first page was tallied');
    });
    await readAt(RECORDS, async () => {
      const status = await readEveryDoor('at the last record of the type');
      assert.equal(doneOf(status.counts), RECORDS - 1, 'the second page is tallied as its records landed');
      assertOneTotal(status, 'at the last record of the type, the second page written and tallied as it landed');
    });

    const finished = await door.runSettled(S, 'the run to complete');
    assert.equal(finished?.state, 'complete', `the run is not complete once its work settled: ${JSON.stringify(finished)}`);
    assert.equal(doneOf(finished.counts), RECORDS);
    const status = await readEveryDoor('the finished run');
    assert.equal(status.state, 'complete');
    assert.equal(status.left, 0, 'a finished run has nothing left');
    assert.equal(doneOf(status.counts), RECORDS);
  });
});
