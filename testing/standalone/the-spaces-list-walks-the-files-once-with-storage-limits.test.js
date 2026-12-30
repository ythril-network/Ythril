/**
 * With storage limits set, the spaces list reads the instance's usage and each space's usage from ONE measurement, kept for the
 * listing's cache age (Q-1039).
 *
 * ## The rules
 *
 *  1. `measureListingUsage(ids, { instance: true })` (`server/src/spaces/space-usage.ts`) answers each space's usage and the instance
 *     figure from one walk of the files tree; a second call within `LISTING_USAGE_MAX_AGE_MS` stats nothing.
 *  2. In one answer, the per-space subtotals sum to the instance's files figure (every file of the fixture sits in a space folder, and
 *     no chunked upload is staged).
 *  3. `GET /api/spaces` (`server/src/api/spaces.ts`) reads its usage only through `measureListingUsage`: it calls neither
 *     `measureUsage` nor `measureSpaceUsage` itself. Bundle-29 cached the per-space walk for 30 s, but with storage limits set the
 *     route then called `measureUsage()` with no age, which walked every space's files again on each overview load.
 *
 * ## How it is observed
 *
 * The walk reaches the file system through `node:fs/promises`; the case counts `stat` calls on that shared module object. The store is
 * not running, so the brain half of the figure is a floor with its reason; the files half is what this test reads. Whether limits are
 * set is the route's question (`getStorageConfig()`); the case asks for the instance figure as the route does when they are.
 *
 * ## Seen red
 *
 * On 5ad08d7d0 `measureListingUsage` does not exist, and `server/src/api/spaces.ts` calls `measureUsage()` beside
 * `measureSpaceUsage`.
 *
 * Run: npm run build:server, then node --test testing/standalone/the-spaces-list-walks-the-files-once-with-storage-limits.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripComments } from './_strip-comments.mjs';

const GiB = 1024 ** 3;
const SPACES = ['la', 'lb'];
const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const tmpDir = fs.mkdtempSync(path.join(process.env['TEST_TMP'] || os.tmpdir(), 'ythril-listing-usage-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'listing', instanceLabel: 'test', tokens: [], networks: [],
  spaces: SPACES.map(id => ({ id, label: id, folders: [] })),
}, null, 2), { mode: 0o600 });

const filesOf = (space) => path.join(process.env['DATA_ROOT'], 'files', space);

/** How many `fsp.stat` calls `fn` makes. */
async function statsDuring(fn) {
  const original = fsp.stat;
  let n = 0;
  fsp.stat = async function counted(...args) { n++; return original.apply(this, args); };
  try { return { value: await fn(), stats: n }; } finally { fsp.stat = original; }
}

let usage;
let quota;

describe('with storage limits set, the spaces list walks the files once per cache age', () => {
  before(async () => {
    for (const [s, n] of [['la', 30], ['lb', 12]]) {
      fs.mkdirSync(path.join(filesOf(s), 'd'), { recursive: true });
      for (let i = 0; i < n; i++) fs.writeFileSync(path.join(filesOf(s), i % 2 ? 'd' : '', `f${i}.txt`), 'y'.repeat(11 + i * 5));
    }
    (await import('../../server/dist/config/loader.js')).loadConfig();
    usage = await import('../../server/dist/spaces/space-usage.js');
    quota = await import('../../server/dist/quota/quota.js');
  });

  after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } });

  it('two listings within the cache age walk once, and the per-space subtotals sum to the instance figure in one answer', async () => {
    assert.equal(typeof usage.measureListingUsage, 'function', 'space-usage.js has no measureListingUsage: the listing has no one reader of both figures');
    quota.invalidateUsageCache();
    const first = await statsDuring(() => usage.measureListingUsage(SPACES, { instance: true }));
    assert.ok(first.stats > 0, 'the first listing after an invalidation walked nothing');
    const { bySpace, instance } = first.value;
    assert.ok(instance && typeof instance.files === 'number', 'the listing with limits set answered no instance figure');
    const sum = SPACES.reduce((acc, s) => acc + Math.round(bySpace.get(s).usageFilesGiB * GiB), 0);
    assert.equal(sum, Math.round(instance.files * GiB), 'the per-space subtotals do not sum to the instance files figure of the same answer');
    const second = await statsDuring(() => usage.measureListingUsage(SPACES, { instance: true }));
    assert.equal(second.stats, 0, `the second listing within ${quota.LISTING_USAGE_MAX_AGE_MS} ms walked again (${second.stats} stats)`);
    quota.invalidateUsageCache();
  });

  it('GET /api/spaces reads its usage only through measureListingUsage', () => {
    const src = stripComments(fs.readFileSync(path.join(repoRoot, 'server', 'src', 'api', 'spaces.ts'), 'utf8'));
    assert.match(src, /\bmeasureListingUsage\(/, 'server/src/api/spaces.ts does not call measureListingUsage');
    const own = [...src.matchAll(/\b(measureUsage|measureSpaceUsage)\(/g)].map(m => m[1]);
    assert.deepEqual(own, [], `server/src/api/spaces.ts measures usage itself (${own.join(', ')}), so a listing with limits set walks twice`);
  });
});
