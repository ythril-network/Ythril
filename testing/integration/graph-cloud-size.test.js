/**
 * The size budget of the whole-space cloud (Q-1070, DEC-F48-2): at 20k records and 1.6 edges per record (the y-flows ratio), with names as long
 * as y-flows' on average, the raw answer of `GET /api/brain/spaces/:spaceId/graph-cloud` is at most 2 MB.
 *
 * It is its own file because the 20k records and 32k edges are written through the bulk door, 500 to a call, and that is nearly all the time of
 * the cloud's route cases: together they ran past the per-file budget. The route's other cases are `graph-cloud.test.js`.
 *
 * ## Its time alone
 *
 * Alone it takes 55 s (measured 2026-12-04). That was at 2 CPUs with the stack up and the host shared with other runs; 63 s with 4 bulk calls in
 * flight and 95 s with one. Its margin under the per-file budget is thin: the writes, eight bulk calls at a time, are nearly all of it.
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
/** What one bulk array takes (`BULK_MAX_PER_TYPE`). */
const BULK_BATCH = 500;

/** Bulk calls in flight at once: the writes are independent, and one after another they were most of the file's time. */
const IN_FLIGHT = 8;

let token;
const created = [];

/** `0, step, 2 * step ...` below `total`. */
const range = (total, step) => Array.from({ length: Math.ceil(total / step) }, (_, i) => i * step);

/** `work` over `items`, `IN_FLIGHT` at a time; the first failure fails the whole. */
async function inGroups(items, work) {
  for (let i = 0; i < items.length; i += IN_FLIGHT) await Promise.all(items.slice(i, i + IN_FLIGHT).map(work));
}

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
    const typeNames = ['Phase', 'Gate', 'Work-Item', 'Check-Item', 'Jev-Decision', 'Question', 'Convention', 'Assignment', 'Flow', 'Pitfall'];
    const labels = ['contains', 'follows', 'checks', 'refers-to', 'watch-for', 'calls', 'measured-by', 'resolves'];
    const recordIds = new Array(BIG_RECORDS);
    await inGroups(range(BIG_RECORDS, BULK_BATCH), async (start) => {
      const entities = [];
      for (let i = start; i < Math.min(start + BULK_BATCH, BIG_RECORDS); i++) {
        const type = typeNames[i % typeNames.length];
        entities.push({ $ref: `r${i}`, name: `synthetic ${type.toLowerCase()} record ${String(i).padStart(6, '0')}`, type, suppressEmbeddings: true });
      }
      const body = await probe.bulk(token, BIG, { entities });
      for (let i = start; i < start + entities.length; i++) recordIds[i] = body.refs[`r${i}`].id;
    });
    let seed = 20261204;
    const next = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * n); };
    const edgeCount = Math.round(BIG_RECORDS * BIG_EDGES_PER_RECORD);
    // the edges are drawn first, in one order, so a run draws the same graph whatever the order the calls land in
    const batches = range(edgeCount, BULK_BATCH).map((start) => {
      const edges = [];
      for (let e = start; e < Math.min(start + BULK_BATCH, edgeCount); e++) {
        const a = next(BIG_RECORDS);
        let b = next(BIG_RECORDS);
        if (b === a) b = (a + 1) % BIG_RECORDS;
        edges.push({ from: recordIds[a], to: recordIds[b], label: labels[e % labels.length], suppressEmbeddings: true });
      }
      return edges;
    });
    await inGroups(batches, (edges) => probe.bulk(token, BIG, { edges }));
    const r = await probe.cloud(token, BIG);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.equal(r.body.ids.length, BIG_RECORDS);
    assert.equal(r.body.edgeLabel.length, edgeCount);
    const meanName = r.body.names.reduce((n, s) => n + s.length, 0) / r.body.names.length;
    assert.ok(meanName >= YFLOWS_MEAN_NAME, `the names are as long as y-flows' on average: ${meanName}`);
    const bytes = Buffer.byteLength(r.text, 'utf8');
    console.log(`graph-cloud: ${BIG_RECORDS} records, ${edgeCount} edges answer ${bytes} bytes raw`);
    assert.ok(bytes <= SIZE_BUDGET_BYTES, `${bytes} bytes is over the ${SIZE_BUDGET_BYTES}-byte budget`);
  });
});
