/**
 * The size budget of the whole-space cloud (Q-1070, DEC-F48-2): at 20k records and 1.6 edges per record (the y-flows ratio), with names as long
 * as y-flows' on average, the raw answer of `GET /api/brain/spaces/:spaceId/graph-cloud` is at most 2 MB.
 *
 * It is its own file because the 20k records and 32k edges are written through the bulk door, 500 to a call, and that is nearly all the time of
 * the cloud's route cases: together they ran past the per-file budget. The route's other cases are `graph-cloud.test.js`.
 *
 * Bundle-443 adds the kinds to the same space: `kinds=all` costs the answer four counts per member and no byte per record (the second case, which
 * reads the space the first one seeded).
 *
 * ## Its time alone
 *
 * Alone it takes 35 s (measured 2026-12-04). That was at 2 CPUs with the stack up and the host shared with other runs, where the file took 55 s to
 * 67 s when each edge was an item of its own. The edges are the time: written inside the record they leave, one bulk call plans them in about a
 * third of the time, and records of a group go in eight calls at a time. A third of the per-file budget stays free.
 *
 * Run: node --test testing/integration/graph-cloud-size.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, delWithBody } from '../sync/helpers.js';
import * as probe from '../_shared/graph-cloud-probe.mjs';
import { seedSyntheticGraph } from '../_shared/synthetic-graph-seed.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, '..', 'sync', 'configs');
const RUN = Date.now();

const BIG = `graph-cloud-big-${RUN}`;

/** DEC-F48-2: the raw answer at 20k records is at most this many bytes. */
const SIZE_BUDGET_BYTES = 2_000_000;
const BIG_RECORDS = 20_000;
const BIG_EDGES_PER_RECORD = 1.6;
/** The mean name length of the y-flows export the budget was set on (31.8 characters). */
const YFLOWS_MEAN_NAME = 31.8;
/** Bulk calls in flight at once: the writes are independent, and one after another they were most of the file's time. */
const IN_FLIGHT = 8;

/** What the names of the fields `kinds=all` adds (`kinds`, `memberKindRecords`, `links`, `linkLabel`) and their values may take: bytes, not a byte per record. */
const KINDS_OVERHEAD_BYTES = 512;

let token;
let plainBytes = 0;
const created = [];

before(() => {
  token = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
});

after(async () => {
  for (const id of created.reverse()) {
    await delWithBody(INSTANCES.a, token, `/api/spaces/${id}`, { confirm: true }).catch(() => {});
  }
});

describe('the size budget', () => {
  it(`a ${BIG_RECORDS}-record space answers at most ${SIZE_BUDGET_BYTES} bytes raw`, async () => {
    await probe.makeSpace(token, created, BIG);
    // the graph the bench measures too (synthetic-graph-seed.mjs): the y-flows mix, 1.6 edges per record, written with their records
    const edgeCount = Math.round(BIG_RECORDS * BIG_EDGES_PER_RECORD);
    const seeded = await seedSyntheticGraph((entities) => probe.bulk(token, BIG, { entities }),
      { records: BIG_RECORDS, edgesPerRecord: BIG_EDGES_PER_RECORD, inFlight: IN_FLIGHT });
    assert.equal(seeded.edgeCount, edgeCount, 'the calls carry the 1.6 edges per record the budget was set on');
    const r = await probe.cloud(token, BIG);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.equal(r.body.ids.length, BIG_RECORDS);
    assert.equal(r.body.edgeLabel.length, edgeCount);
    const meanName = r.body.names.reduce((n, s) => n + s.length, 0) / r.body.names.length;
    assert.ok(meanName >= YFLOWS_MEAN_NAME, `the names are as long as y-flows' on average: ${meanName}`);
    const bytes = Buffer.byteLength(r.text, 'utf8');
    console.log(`graph-cloud: ${BIG_RECORDS} records, ${edgeCount} edges answer ${bytes} bytes raw`);
    assert.ok(bytes <= SIZE_BUDGET_BYTES, `${bytes} bytes is over the ${SIZE_BUDGET_BYTES}-byte budget`);
    plainBytes = bytes;
  });

  // Bundle-443: the kinds are counts per member (4 numbers), never a number per record, so asking for them costs the answer no per-record byte.
  it('kinds=all adds no per-record bytes to the same space: four counts per member, and the 2 MB budget still holds', async () => {
    assert.ok(plainBytes > 0, 'the case above seeded the space and read it plain');
    const r = await probe.cloud(token, BIG, { query: 'kinds=all' });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.deepEqual(r.body.memberKindRecords, [BIG_RECORDS, 0, 0, 0], 'every record is an entity, counted once for the member');
    assert.equal(r.body.ids.length, BIG_RECORDS);
    assert.ok(!('cut' in r.body), 'the space is under every ceiling: nothing is cut');
    assert.equal(r.body.edgeLabel.length, Math.round(BIG_RECORDS * BIG_EDGES_PER_RECORD));
    const bytes = Buffer.byteLength(r.text, 'utf8');
    console.log(`graph-cloud kinds=all: ${bytes} bytes raw against ${plainBytes} plain`);
    assert.ok(bytes <= plainBytes + KINDS_OVERHEAD_BYTES, `kinds=all costs ${bytes - plainBytes} bytes more than the plain answer; a per-record kind would cost ${BIG_RECORDS} or more`);
    assert.ok(bytes <= SIZE_BUDGET_BYTES, `${bytes} bytes is over the ${SIZE_BUDGET_BYTES}-byte budget`);
  });
});
