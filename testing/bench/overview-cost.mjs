/**
 * What the overview reads cost on a large instance — the measurement `Q-106` is priced on.
 *
 * ## Why this exists
 *
 * The Brain overview asks three things on every page load: a space's stats (`GET /api/brain/spaces/:id/stats`, MCP `space_stats`), the spaces
 * list with each space's file usage (`GET /api/spaces`, MCP `list_spaces`), and a directory listing. Each read its subject one piece at a
 * time: the stats awaited each count in turn, the usage walked every space's files tree with one `stat` after the other, and the listing
 * read each entry's size in turn. None of it had been measured past a few hundred records or files.
 *
 * This seeds one size N (records in one space; files spread over four spaces' trees; a folder of N/10 entries) and times, as the doors
 * call them:
 *
 *  - `stats`: `spaceStatsAnswer` (both doors' stats body), median of 7;
 *  - `usageCold`: `measureSpaceUsage` over the four spaces with no usage measured before it (the spaces list's usage figure);
 *  - `usageRepeat`: the same read again, median of 5 (a listing reloaded within the usage cache's age);
 *  - `limitsCold`, `limitsRepeat`: the listing's read with storage limits set, which also shows the instance figure, as the route of the
 *    build under test makes it (`limitsReadIs` names which), cold and then median of 5 (Q-1039);
 *  - `listing`: `listDir` of the N/10-entry folder, median of 5.
 *
 * Run it on the unchanged code and on the change, at 4 000 and 40 000, with nobody else's heavy run on the machine
 * (`docker-booking.js status`). It needs a Mongo the harness accepts and a built server:
 *
 *   npm run build:server
 *   YTHRIL_TEST_MONGO_PORT=<port> node testing/bench/overview-cost.mjs 4000 <scratch dir>
 *
 * The files tree is written under `<scratch dir>/overview-<N>` once and reused by later runs (it is the slow part of the seed);
 * the scratch dir is never under the checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openTestMongo, closeTestMongo } from '../standalone/_mongo-harness.mjs';

const N = Number(process.argv[2] ?? 4000);
const scratch = process.argv[3];
if (!Number.isInteger(N) || N < 100 || !scratch) {
  console.error('usage: node testing/bench/overview-cost.mjs <N records, >= 100> <scratch dir outside the checkout>');
  process.exit(2);
}
const root = path.resolve(scratch, `overview-${N}`);
const SPACE = 'ovstats';
const FILE_SPACES = ['ovf0', 'ovf1', 'ovf2', 'ovf3'];
const DIRS_PER_SPACE = 100;
const LIST_SPACE = 'ovlist';
const LIST_ENTRIES = Math.round(N / 10);

process.env['CONFIG_PATH'] = path.join(root, 'config.json');
process.env['DATA_ROOT'] = path.join(root, 'data');
fs.mkdirSync(process.env['DATA_ROOT'], { recursive: true });
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'overview-bench', instanceLabel: 'bench', tokens: [], networks: [],
  spaces: [SPACE, ...FILE_SPACES, LIST_SPACE].map(id => ({ id, label: id, folders: [], completeLinkage: true })),
}, null, 2), { mode: 0o600 });

/** Write the files trees once: N files over the four spaces, and the listing folder. */
function seedFiles() {
  const done = path.join(root, 'seeded');
  if (fs.existsSync(done)) return 0;
  const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    const dir = path.join(process.env['DATA_ROOT'], 'files', FILE_SPACES[i % FILE_SPACES.length], `d${i % DIRS_PER_SPACE}`);
    if (i < FILE_SPACES.length * DIRS_PER_SPACE) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `f${i}.md`), 'x'.repeat(100 + (i % 900)));
  }
  const listDir = path.join(process.env['DATA_ROOT'], 'files', LIST_SPACE, 'big');
  fs.mkdirSync(listDir, { recursive: true });
  for (let i = 0; i < LIST_ENTRIES; i++) fs.writeFileSync(path.join(listDir, `e${i}.txt`), 'y'.repeat(10 + (i % 500)));
  fs.writeFileSync(done, '');
  return Date.now() - t0;
}

const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
async function timed(fn) { const s = performance.now(); const v = await fn(); return { ms: performance.now() - s, v }; }

const seedFilesMs = seedFiles();
const mongo = await openTestMongo('overviewbench');
(await import('../../server/dist/config/loader.js')).loadConfig();
const { spaceStatsAnswer } = await import('../../server/dist/spaces/space-meta-answer.js');
const { measureSpaceUsage } = await import('../../server/dist/spaces/space-usage.js');
const { invalidateUsageCache } = await import('../../server/dist/quota/quota.js');
const { listDir } = await import('../../server/dist/files/files.js');

const t0 = Date.now();
const seed = async (suffix, n, make) => {
  for (let i = 0; i < n; i += 5_000) {
    await mongo.col(`${SPACE}_${suffix}`).insertMany(Array.from({ length: Math.min(5_000, n - i) }, (_, j) => make(i + j)), { ordered: false });
  }
};
await seed('entities', Math.round(N * 0.6), i => ({ _id: `e${i}`, spaceId: SPACE, name: `entity ${i}`, type: `t${i % 20}`, seq: i }));
await seed('facts', Math.round(N * 0.2), i => ({ _id: `f${i}`, spaceId: SPACE, fact: `fact ${i}`, seq: i }));
await seed('edges', Math.round(N * 0.1), i => ({ _id: `g${i}`, spaceId: SPACE, from: `e${i}`, to: `e${i + 1}`, label: 'rel', seq: i }));
await seed('chrono', Math.round(N * 0.1), i => ({ _id: `c${i}`, spaceId: SPACE, title: `event ${i}`, kind: 'event', seq: i }));
await seed('files', Math.round(N * 0.1), i => ({ _id: `p${i}`, spaceId: SPACE, path: `doc${i}.md`, seq: i }));
const seedDbMs = Date.now() - t0;

const stats = [];
let statsAnswer;
for (let i = 0; i < 7; i++) { const r = await timed(() => spaceStatsAnswer(SPACE, [SPACE])); stats.push(r.ms); statsAnswer = r.v; }
if (statsAnswer.entities !== Math.round(N * 0.6)) throw new Error(`stats did not see the seed: ${JSON.stringify(statsAnswer)}`);

invalidateUsageCache();
const cold = await timed(() => measureSpaceUsage(FILE_SPACES));
// The files' part alone; a build before 7.0 has only `usageGiB`, which was the files.
const seenGiB = FILE_SPACES.reduce((n, id) => n + (cold.v.get(id)?.usageFilesGiB ?? cold.v.get(id)?.usageGiB ?? 0), 0);
if (!(seenGiB > 0)) throw new Error('the usage read saw no files');
const repeat = [];
for (let i = 0; i < 5; i++) repeat.push((await timed(() => measureSpaceUsage(FILE_SPACES))).ms);

// With storage limits set the spaces list also shows the instance figure (Q-1039). The read is timed as the route makes it on the build
// under test: one `measureListingUsage(ids, { instance: true })` where the build has it, else the per-space read followed by the exact
// instance measure the route called before. `limitsRepeatMedianMs` is a reload within the cache's age, the overview's every-load cost.
const usageModule = await import('../../server/dist/spaces/space-usage.js');
const { measureUsage } = await import('../../server/dist/quota/quota.js');
const limitsRead = usageModule.measureListingUsage
  ? () => usageModule.measureListingUsage(FILE_SPACES, { instance: true })
  : async () => { await measureSpaceUsage(FILE_SPACES); return measureUsage(); };
invalidateUsageCache();
const limitsCold = await timed(limitsRead);
const limitsRepeat = [];
for (let i = 0; i < 5; i++) limitsRepeat.push((await timed(limitsRead)).ms);

const listing = [];
for (let i = 0; i < 5; i++) {
  const r = await timed(() => listDir(LIST_SPACE, 'big'));
  if (r.v.length !== LIST_ENTRIES || r.v.some(e => typeof e.size !== 'number')) throw new Error('the listing did not read every entry');
  listing.push(r.ms);
}

await closeTestMongo();
const round = x => Math.round(x * 10) / 10;
console.log(JSON.stringify({
  bench: 'overview-cost', N, filesInTrees: N, listingEntries: LIST_ENTRIES, seedFilesMs, seedDbMs,
  statsMedianMs: round(median(stats)), usageColdMs: round(cold.ms), usageRepeatMedianMs: round(median(repeat)),
  limitsReadIs: usageModule.measureListingUsage ? 'measureListingUsage' : 'measureSpaceUsage+measureUsage',
  limitsColdMs: round(limitsCold.ms), limitsRepeatMedianMs: round(median(limitsRepeat)), listingMedianMs: round(median(listing)),
}));
