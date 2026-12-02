/**
 * A usage walk that was already running when the usage cache was invalidated never stores its figure (bundle-29, Q-106 review, finding 5).
 *
 * ## The rule
 *
 * `invalidateUsageCache()` is called by every act that frees disk (a delete, a wipe, a dropped space), so the next read measures again.
 * A walk already running reads the tree before the act's effect and stored its figure on finishing, with a fresh `at`: the listing
 * (`LISTING_USAGE_MAX_AGE_MS`, 30 s) and the storage gauge then showed the freed bytes for up to 30 s, the exact figure the invalidate
 * existed to drop. A generation counter, bumped by the invalidate, decides: a walk stores its figure only when the generation it started
 * under is still the current one. The walk still answers its own caller (it asked before the act).
 *
 *  1. an exact measure that starts, is invalidated while it runs and finishes leaves the cache empty;
 *  2. the same for the background refresh the storage gauge starts;
 *  3. a walk with no invalidate in its way still stores (the control), and a walk that starts after the invalidate stores too.
 *
 * ## Seen red
 *
 * On 651b6f635 case 1 finds the cache holding the figure of the walk that started before the invalidate.
 *
 * Run: node --test testing/standalone/a-usage-walk-started-before-an-invalidate-does-not-store-its-figure.test.js
 * (after `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from '../_shared/wait-for.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-usage-gen-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'gen', instanceLabel: 'test', tokens: [], networks: [], spaces: [{ id: 'ga', label: 'ga' }] }, null, 2), { mode: 0o600 });

let quota;

describe('a usage walk started before an invalidate does not store its figure', () => {
  before(async () => {
    fs.mkdirSync(path.join(process.env['DATA_ROOT'], 'files', 'ga'), { recursive: true });
    fs.writeFileSync(path.join(process.env['DATA_ROOT'], 'files', 'ga', 'f.txt'), 'x'.repeat(4096));
    (await import('../../server/dist/config/loader.js')).loadConfig();
    quota = await import('../../server/dist/quota/quota.js');
  });

  after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } });

  it('control: a walk nothing invalidates stores its figure', async () => {
    quota.invalidateUsageCache();
    await quota.measureUsage(0);
    assert.ok(quota.peekUsage(), 'a finished walk stored nothing');
  });

  it('an exact measure invalidated while it runs answers its caller and leaves the cache empty', async () => {
    quota.invalidateUsageCache();
    const walk = quota.measureUsage(0);   // the file walk awaits the file system, so the walk is still running on the next line
    quota.invalidateUsageCache();
    await walk;
    assert.equal(quota.peekUsage(), null, 'the walk that started before the invalidate stored its pre-invalidate figure');
  });

  it('a background refresh invalidated while it runs leaves the cache empty', async () => {
    quota.invalidateUsageCache();
    quota.refreshUsageInBackground();
    assert.ok(quota.usageRefreshInFlight(), 'fixture: the refresh finished before the invalidate');
    quota.invalidateUsageCache();
    await waitFor(() => !quota.usageRefreshInFlight(), 10_000, 5, () => 'the background refresh never finished');
    assert.equal(quota.peekUsage(), null, 'the refresh that started before the invalidate stored its pre-invalidate figure');
  });

  it('a refresh asked for after the invalidate does not wait on the walk that was overtaken: it walks and stores', async () => {
    quota.invalidateUsageCache();
    quota.refreshUsageInBackground();      // the walk the invalidate overtakes
    quota.invalidateUsageCache();
    quota.refreshUsageInBackground();      // asked for after it: not coalesced with a walk whose figure is thrown away
    await waitFor(() => !quota.usageRefreshInFlight(), 10_000, 5, () => 'the background refresh never finished');
    assert.ok(quota.peekUsage(), 'the refresh asked for after the invalidate stored nothing: it waited on the overtaken walk');
  });

  it('a walk that starts after the invalidate stores its figure', async () => {
    quota.invalidateUsageCache();
    await quota.measureUsage(0);
    assert.ok(quota.peekUsage(), 'the walk after the invalidate was not stored either');
  });
});
