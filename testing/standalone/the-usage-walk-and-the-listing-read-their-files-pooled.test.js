/**
 * The spaces list's usage figure is one pooled walk kept in the usage cache, and a directory listing reads its entries pooled
 * (bundle-29, Q-106).
 *
 * ## The rules
 *
 *  1. `measureSpaceUsage` (the usage of `GET /api/spaces` and MCP `list_spaces`) answers each space's bytes in files as a serial walk of that
 *     space's tree counts them: the same total, per space, whatever order the pool finished in.
 *  2. It is read from ONE walk of the files tree, the one the instance's usage cache holds (`quota.ts`), so the quota, the metric and
 *     the listing read one measurement: after the listing the cache holds a measurement, and a second listing within the cache's age
 *     walks nothing (a file written in between is not seen), while `invalidateUsageCache` makes the next one walk again.
 *  3. The walk stats files with several in flight at once, and never more than its pool.
 *  4. `listDir` answers the same entries, with sizes, as before, and reads them with several in flight at once.
 *
 * ## How it is observed
 *
 * The walk and the listing reach the file system through `node:fs/promises`, one shared module object; the case counts the calls in
 * flight on it (`stat` for the walk, `open` for the listing, whose size read opens the file to tell ciphertext from plaintext). The
 * expected bytes come from the test's own synchronous walk of the tree it wrote, never from the code under test.
 *
 * ## Seen red
 *
 * On 566582714 the walk awaits one `stat` after the other, the listing one size read after the other (one in flight at a time),
 * `measureSpaceUsage` walks every space's tree on every call without touching the usage cache (nothing to peek after it, and the file
 * written between two listings is seen at once).
 *
 * Run: npm run build:server, then node --test testing/standalone/the-usage-walk-and-the-listing-read-their-files-pooled.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const GiB = 1024 ** 3;
const SPACES = ['wa', 'wb', 'wc'];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-pooled-walk-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
  instanceId: 'walk', instanceLabel: 'test', tokens: [], networks: [],
  spaces: [...SPACES, 'wl'].map(id => ({ id, label: id, folders: [], completeLinkage: true })),
}, null, 2), { mode: 0o600 });

/** Bytes under `dir`, by a plain synchronous walk: the reference the pooled walk is held to. */
function serialBytes(dir) {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) n += serialBytes(full); else if (e.isFile()) n += fs.statSync(full).size;
  }
  return n;
}

/** The most calls of `fsp[name]` in flight at once while `fn` runs. */
async function mostInFlight(name, fn) {
  const original = fsp[name];
  let inFlight = 0; let most = 0;
  fsp[name] = async function counted(...args) {
    inFlight++; most = Math.max(most, inFlight);
    // A turn of the event loop inside the call, so a serial caller and a pooled one differ even on a fast disk.
    await new Promise(r => setImmediate(r));
    try { return await original.apply(this, args); } finally { inFlight--; }
  };
  try { return { value: await fn(), most }; } finally { fsp[name] = original; }
}

const filesOf = (space) => path.join(process.env['DATA_ROOT'], 'files', space);
let usage, quota, files;

describe('the usage walk and the listing read their files pooled', () => {
  before(async () => {
    // Three spaces of unequal trees: nested folders, an empty folder, and the third space empty.
    for (const [s, n] of [['wa', 120], ['wb', 45]]) {
      for (let i = 0; i < n; i++) {
        const dir = path.join(filesOf(s), `d${i % 7}`, i % 3 === 0 ? 'deep' : '');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `f${i}.txt`), 'z'.repeat(17 + i * 3));
      }
    }
    fs.mkdirSync(path.join(filesOf('wb'), 'empty'), { recursive: true });
    fs.mkdirSync(filesOf('wc'), { recursive: true });
    fs.mkdirSync(path.join(filesOf('wl'), 'big'), { recursive: true });
    for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(filesOf('wl'), 'big', `e${i}.md`), 'q'.repeat(5 + i));
    fs.mkdirSync(path.join(filesOf('wl'), 'big', 'sub'));
    (await import('../../server/dist/config/loader.js')).loadConfig();
    usage = await import('../../server/dist/spaces/space-usage.js');
    quota = await import('../../server/dist/quota/quota.js');
    files = await import('../../server/dist/files/files.js');
  });

  after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } });

  it('each space\'s usage is the bytes a serial walk of its tree counts, read with several stats in flight and never more than the pool', async () => {
    quota.invalidateUsageCache();
    const { value, most } = await mostInFlight('stat', () => usage.measureSpaceUsage(SPACES));
    for (const s of SPACES) {
      const got = value.get(s);
      assert.ok(got, `no usage for ${s}`);
      assert.equal(Math.round(got.usageFilesGiB * GiB), serialBytes(filesOf(s)), `${s}: the pooled walk's subtotal differs from a serial walk's`);
      // No store runs here, so the records' part is a floor with its reason (Q-982); the files' part is what this test reads.
      assert.deepEqual(got.incomplete.filter((why) => !why.startsWith('records')), [], `${s} read as incomplete`);
    }
    // More than one per space: spaces measured side by side, each walked one file after the other, reach at most one stat per space.
    assert.ok(most > SPACES.length, `at most ${most} stats were in flight for ${SPACES.length} spaces: each tree is walked one file after the other`);
    const { FILE_SYSTEM_POOL } = await import('../../server/dist/util/map-limit.js');
    assert.ok(most <= FILE_SYSTEM_POOL, `${most} stats in flight, over the walk's pool of ${FILE_SYSTEM_POOL}`);
  });

  it('the listing reads the quota\'s cached walk, or its own files-only walk: a second listing within its age walks nothing, an invalidation walks again', async () => {
    const added = 4096;
    quota.invalidateUsageCache();
    await quota.measureUsage(0);
    fs.writeFileSync(path.join(filesOf('wc'), 'late.bin'), Buffer.alloc(added));
    try {
      const fromQuota = await usage.measureSpaceUsage(SPACES);
      assert.equal(Math.round(fromQuota.get('wc').usageFilesGiB * GiB), 0, 'a listing within the age of the quota\'s walk walked the tree again');
    } finally { fs.rmSync(path.join(filesOf('wc'), 'late.bin'), { force: true }); }
    quota.invalidateUsageCache();
    const first = await usage.measureSpaceUsage(SPACES);
    fs.writeFileSync(path.join(filesOf('wc'), 'late.bin'), Buffer.alloc(added));
    try {
      const second = await usage.measureSpaceUsage(SPACES);
      assert.equal(second.get('wc').usageFilesGiB, first.get('wc').usageFilesGiB,
        'a file written between two listings within the cache\'s age was seen: the second listing walked the tree again');
      quota.invalidateUsageCache();
      const third = await usage.measureSpaceUsage(SPACES);
      assert.equal(Math.round(third.get('wc').usageFilesGiB * GiB), added, 'after an invalidation the next listing must walk and see the file');
    } finally { fs.rmSync(path.join(filesOf('wc'), 'late.bin'), { force: true }); quota.invalidateUsageCache(); }
  });

  it('a listing over a usage cache older than its age walks the files alone: the whole measurement, which reads the store, is not run and its cache is left as it was (round 2)', async (t) => {
    quota.invalidateUsageCache();
    await quota.measureUsage(0);
    const cached = quota.peekUsage();
    assert.ok(cached, 'the quota\'s walk left no cache to age');
    // The clock is read through `Date.now`: move it past the listing's age, so the cache is stale to the listing and the case does not wait.
    const real = Date.now();
    t.mock.method(Date, 'now', () => real + quota.LISTING_USAGE_MAX_AGE_MS + 1_000);
    try {
      const listed = await usage.measureSpaceUsage(SPACES);
      for (const s of SPACES) assert.equal(Math.round(listed.get(s).usageFilesGiB * GiB), serialBytes(filesOf(s)), `${s}: the listing over a stale cache is not the tree's bytes`);
      const after = quota.peekUsage();
      // The whole measurement (files, chunks and the store's `dbStats`) replaces the cache; a files-only walk does not. A cache that
      // was replaced reads as young again.
      assert.ok(after && after.ageMs >= quota.LISTING_USAGE_MAX_AGE_MS, `the listing re-ran the whole measurement (the store read included): the usage cache is ${after?.ageMs} ms old, was stale`);
    } finally { t.mock.reset(); quota.invalidateUsageCache(); }
  });

  it('a directory listing answers every entry with its size, reading the sizes with several in flight', async () => {
    const { value, most } = await mostInFlight('open', () => files.listDir('wl', 'big'));
    const expected = fs.readdirSync(path.join(filesOf('wl'), 'big'), { withFileTypes: true })
      .map(e => e.isDirectory() ? { name: e.name, type: 'dir' } : { name: e.name, type: 'file', size: fs.statSync(path.join(filesOf('wl'), 'big', e.name)).size })
      .sort((a, b) => a.name.localeCompare(b.name));
    const got = value.map(({ modifiedAt: _m, ...e }) => e).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(got, expected, 'the listing answered other entries than the folder holds');
    assert.ok(value.filter(e => e.type === 'file').every(e => typeof e.modifiedAt === 'string'), 'a file entry lost its modifiedAt');
    assert.ok(most > 1, `at most ${most} size read was in flight: the listing reads one entry after the other`);
  });
});
