/**
 * What a Brain list page, a job claim, the embed-job listing and a folder's file rows cost at size — the measurement `Q-104` is priced on.
 *
 * ## Why this exists
 *
 * Every list page a door serves (`POST /api/filter` and MCP `filter`, both through `queryBrain`) orders by landing order or by a `sort=`
 * field, and narrows by a type, an edge label or a tag. Nothing had timed those shapes past a few thousand records, where a sort the
 * index does not serve still fits in memory; with 768-dimension vectors in the documents it does not at 40 000.
 *
 * This seeds one size N in each of the five list collections (vectors on entities and facts), N/10 media and embed jobs, builds the
 * product's own index declaration, and times, each the median of 5:
 *
 *  - `default` and `defaultDeep`: a page in landing order, at the front and 90 % deep;
 *  - `sortDesc` / `sortAsc`: one page per field of `SORTABLE_FIELDS` (files to chrono), ordered by `toMongoSort`; the family's worst
 *    and median are reported, and every shape on its own under `shapes`;
 *  - `sortDeep`: the same sorts 90 % deep;
 *  - `equality`: `type = X` on the four record collections and `label = X` on the edges, in landing order;
 *  - `tagRare`: an exact tag twelve records carry, in landing order;
 *  - `mediaClaim`: `claimNextJob` with the pending jobs behind completed ones;
 *  - `embedList`: `listEmbedJobs` with no status;
 *  - `dirPrefix`: one folder's live file rows, the prefix range the merged listing reads;
 *  - `insert1000`: 1 000 entity inserts with their vectors (what the indexes cost a writer).
 *
 * Run it on the unchanged code and on the change, at 4 000 and 40 000, with nobody else's heavy run on the machine
 * (`docker-booking.js status`). It needs a Mongo the harness accepts and a built server:
 *
 *   npm run build:server
 *   YTHRIL_TEST_MONGO_PORT=<port> node testing/bench/list-shapes-cost.mjs 4000 <scratch dir outside the checkout>
 */
import fs from 'node:fs';
import path from 'node:path';
import { openTestMongo, closeTestMongo } from '../standalone/_mongo-harness.mjs';

const N = Number(process.argv[2] ?? 4000);
const scratch = process.argv[3];
if (!Number.isInteger(N) || N < 1000 || !scratch) {
  console.error('usage: node testing/bench/list-shapes-cost.mjs <N records, >= 1000> <scratch dir outside the checkout>');
  process.exit(2);
}
const root = path.resolve(scratch, `list-shapes-${N}`);
const SPACE = 'lsbench';
const PARTS = ['entities', 'edges', 'facts', 'chrono', 'files'];
const VECTOR_PARTS = new Set(['entities', 'facts']);
const DIMS = 768;
const TYPES = 20;
const RARE_TAG = 'rare-tag';
const POS0 = 1_790_000_000_000_000;
const PAGE = 50;

fs.mkdirSync(root, { recursive: true });
process.env['CONFIG_PATH'] = path.join(root, 'config.json');
process.env['DATA_ROOT'] = path.join(root, 'data');
fs.mkdirSync(process.env['DATA_ROOT'], { recursive: true });
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'list-shapes-bench', instanceLabel: 'bench', tokens: [], networks: [],
  spaces: [{ id: SPACE, label: SPACE, folders: [], meta: { suppressEmbeddings: true } }],
}, null, 2), { mode: 0o600 });

const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const round = x => Math.round(x * 10) / 10;
async function timed(fn) { const s = performance.now(); const v = await fn(); return { ms: performance.now() - s, v }; }
async function med5(fn) { const t = []; for (let i = 0; i < 5; i++) t.push((await timed(fn)).ms); return median(t); }
const vector = (i) => Array.from({ length: DIMS }, (_, k) => ((i * 31 + k * 17) % 1000) / 1000);
const iso = (i) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();

const mongo = await openTestMongo('listshapesbench');
(await import('../../server/dist/config/loader.js')).loadConfig();
const { queryBrain } = await import('../../server/dist/brain/query.js');
const { SORTABLE_FIELDS, toMongoSort, LANDING_ORDER } = await import('../../server/dist/brain/list-sort.js');
const { SPACE_INDEXES, buildSpaceIndex } = await import('../../server/dist/spaces/space-indexes.js');
const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
const { claimNextJob, markSpaceMayHaveWork } = await import('../../server/dist/files/media/job-queue.js');
const { listEmbedJobs } = await import('../../server/dist/brain/embed-queue.js');
const { LIVE_FILE_ROW } = await import('../../server/dist/files/live-file-row.js');
const { dirPrefix } = await import('../../server/dist/files/merged-listing.js');

/** One record of `part`, numbered `i`: every sortable and filtered field filled, and a vector where the collection holds one. */
function recordOf(part, i) {
  const base = {
    _id: `${part.slice(0, 2)}${String(i).padStart(7, '0')}`, spaceId: SPACE, seq: i + 1, pos: POS0 + i * 10,
    createdAt: iso(i), updatedAt: iso(N - i), tags: i % 3333 === 7 && i < 12 * 3333 ? [RARE_TAG, `t${i % 1000}`] : [`t${i % 1000}`, `u${i % 77}`],
    properties: {}, author: { instanceId: 'bench', instanceLabel: 'bench' },
    ...(VECTOR_PARTS.has(part) ? { embedding: vector(i) } : {}),
  };
  if (part === 'entities') return { ...base, name: `entity ${(i * 7919) % N}`, type: `type${i % TYPES}` };
  if (part === 'edges') return { ...base, from: `en${i}`, to: `en${i + 1}`, label: `rel${i % TYPES}`, type: `kind${i % 5}`, weight: (i % 100) / 100 };
  if (part === 'facts') return { ...base, fact: `fact ${i}`, type: `type${i % TYPES}` };
  if (part === 'chrono') {
    return { ...base, title: `event ${(i * 7919) % N}`, kind: 'event', type: `type${i % TYPES}`, startsAt: iso(i * 3), endsAt: iso(i * 3 + 60), status: ['upcoming', 'active', 'completed'][i % 3] };
  }
  return { ...base, path: `d${i % 100}/f${String(i).padStart(7, '0')}.md`, sizeBytes: 100 + (i % 900) };
}

const t0 = Date.now();
for (const part of PARTS) {
  const coll = mongo.col(spaceCollection(SPACE, part));
  for (let i = 0; i < N; i += 2_000) {
    await coll.insertMany(Array.from({ length: Math.min(2_000, N - i) }, (_, j) => recordOf(part, i + j)), { ordered: false });
  }
}
const JOBS = Math.round(N / 10);
const now = new Date().toISOString();
await mongo.col(spaceCollection(SPACE, 'mediaJobs')).insertMany(Array.from({ length: JOBS }, (_, i) => ({
  _id: `m${i}.pdf`, spaceId: SPACE, filePath: `m${i}.pdf`, mimeType: 'application/pdf', mediaType: 'text',
  status: i % 10 === 0 ? 'pending' : 'complete', attempts: 0, maxAttempts: 3, lastError: null, claimedAt: null,
  ...(i % 20 === 0 ? { claimableAfter: null } : i % 30 === 0 ? { claimableAfter: '2999-01-01T00:00:00.000Z' } : {}),
  progressAt: now, createdAt: iso(i), updatedAt: iso(i),
})));
await mongo.col(spaceCollection(SPACE, 'embedJobs')).insertMany(Array.from({ length: JOBS }, (_, i) => ({
  _id: `fact:j${i}`, spaceId: SPACE, recordType: 'fact', recordId: `j${i}`, status: ['pending', 'failed', 'processing'][i % 3],
  priority: i % 3, attempts: 0, claimableAfter: null, createdAt: iso(i), updatedAt: iso(JOBS - i), progressAt: now,
})));
const seedDbMs = Date.now() - t0;

const t1 = Date.now();
const failedIndexes = [];
for (const ix of SPACE_INDEXES.filter(i => [...PARTS, 'mediaJobs', 'embedJobs'].includes(i.part))) {
  try { await buildSpaceIndex(SPACE, ix); } catch (err) { failedIndexes.push(`${ix.part}:${JSON.stringify(ix.keys)} ${String(err).slice(0, 80)}`); }
}
const indexMs = Date.now() - t1;

/** One page read through the doors' own reader. */
const page = (part, filter, sort, skip = 0) => queryBrain(SPACE, part, filter, undefined, PAGE, 10_000, skip, sort);
const deep = Math.floor(N * 0.9);

const shapes = {};
const family = (name) => (shapes[name] ??= {});
for (const part of PARTS) {
  family('default')[part] = await med5(() => page(part, {}, { ...LANDING_ORDER }));
  family('defaultDeep')[part] = await med5(() => page(part, {}, { ...LANDING_ORDER }, deep));
  for (const field of SORTABLE_FIELDS[part]) {
    for (const dir of [-1, 1]) {
      const sort = toMongoSort({ field, dir });
      family(dir === -1 ? 'sortDesc' : 'sortAsc')[`${part}.${field}`] = await med5(() => page(part, {}, sort));
    }
    family('sortDeep')[`${part}.${field}`] = await med5(() => page(part, {}, toMongoSort({ field, dir: -1 }), deep));
  }
  if (part !== 'files') family('equality')[`${part}.type`] = await med5(() => page(part, { type: part === 'edges' ? 'kind3' : 'type3' }, { ...LANDING_ORDER }));
  family('tagRare')[part] = await med5(() => page(part, { tags: RARE_TAG }, { ...LANDING_ORDER }));
}
family('equality')['edges.label'] = await med5(() => page('edges', { label: 'rel3' }, { ...LANDING_ORDER }));

const claims = [];
for (let i = 0; i < 5; i++) {
  markSpaceMayHaveWork(SPACE);
  const r = await timed(() => claimNextJob([SPACE]));
  if (!r.v) throw new Error('the media claim found no pending job');
  claims.push(r.ms);
}
const embedList = await med5(async () => {
  const rows = await listEmbedJobs(SPACE, { limit: 50 });
  if (rows.length !== 50) throw new Error(`listEmbedJobs answered ${rows.length} rows`);
});
const prefix = dirPrefix('d7');
const dirRead = await med5(() => mongo.col(spaceCollection(SPACE, 'files')).find(
  { ...LIVE_FILE_ROW, path: { $gte: prefix, $lt: prefix + '￿' } }, { projection: { _id: 1, path: 1, sizeBytes: 1, embeddingStatus: 1, tags: 1 } },
).toArray());

const inserts = await timed(async () => {
  const coll = mongo.col(spaceCollection(SPACE, 'entities'));
  for (let i = 0; i < 1000; i++) await coll.insertOne(recordOf('entities', N + 10 + i));
});

await closeTestMongo();
const summary = Object.fromEntries(Object.entries(shapes).map(([name, rows]) => {
  const ms = Object.values(rows);
  return [name, { medianMs: round(median(ms)), worstMs: round(Math.max(...ms)), worst: Object.entries(rows).sort((a, b) => b[1] - a[1])[0][0] }];
}));
console.log(JSON.stringify({
  bench: 'list-shapes-cost', N, jobs: JOBS, dims: DIMS, seedDbMs, indexMs, failedIndexes,
  ...summary,
  mediaClaim: { medianMs: round(median(claims)) }, embedList: { medianMs: round(embedList) }, dirPrefix: { medianMs: round(dirRead) },
  insert1000: { totalMs: round(inserts.ms) },
  shapes: Object.fromEntries(Object.entries(shapes).map(([k, rows]) => [k, Object.fromEntries(Object.entries(rows).map(([s, v]) => [s, round(v)]))])),
}));
