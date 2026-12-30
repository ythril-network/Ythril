/**
 * An edit another hand makes to config.json beside one of the server's own writes is kept on disk and reloaded, never erased and recorded
 * as the server's own (Q-1044).
 *
 * ## What it prevents
 *
 * The server writes the whole of config.json from the copy it holds and then records the file it produced as its own, so the config watcher
 * does not reload it. An edit that landed after the server last read the file was erased by that write and recorded as the server's own:
 * nothing reloaded it and nothing said so. PR 1721's CI met it (`config-write-safety.test.js:157`): the test relabelled a space about
 * 100 ms after the server's readiness write, and the running server never showed the label in 40 s.
 *
 * Every way a server write can meet such an edit is a case here, through the real loader (no database):
 * 1. a synchronous save of a config the server already held;
 * 2. a background flush whose temp file was written before the edit landed;
 * 3. a change the watcher saw while a write of ours was in flight, which it skips: it must be judged again once that write lands;
 * 4. the gap between the watcher claiming a foreign version and its reload running;
 * 5. a foreign file that does not parse: the server's copy is written, and theirs is kept aside and named in the log;
 * 6. an edit that lands after a watched reload read the file, while the rest of that reload is still at work;
 * 7. an edit that a reload took in while a background flush was writing a copy from before it.
 *
 * The watcher's poll is captured (`fs.watchFile` stubbed), so a case delivers a poll when it means one and waits on no timer.
 *
 * Run: node --test testing/standalone/an-edit-to-config-beside-a-server-write-is-kept.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logLinesDuring } from './_log-lines.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-cfg-beside-'));
const CONFIG_PATH = path.join(dir, 'config.json');
// CONFIG_PATH is read at module-load time: set it BEFORE importing the loader.
process.env['CONFIG_PATH'] = CONFIG_PATH;

const baseConfig = () => ({ instanceId: 'test-instance', instanceLabel: 'base', spaces: [{ id: 's', label: 'Readiness Race' }], tokens: [], networks: [] });
const readDisk = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const turn = () => new Promise(r => setImmediate(r));

/** Another hand edits the file in place, the way `cat >` or an editor's save does: read, change, write back. */
function editByHand(change) {
  const cfg = readDisk();
  change(cfg);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

let loader;
let listener;
let reloads = 0;
let reloadGate = null;
/** What happens once in a watched reload after it read the file: the server's own reload still initialises spaces then. */
let afterRead = null;
const realWatchFile = fs.watchFile;
const realUnwatchFile = fs.unwatchFile;

/** Deliver one poll of the watcher, as `fs.watchFile` does when the file's stat changed, and let the reload it starts finish. */
async function poll() {
  listener({ mtimeMs: Date.now() }, { mtimeMs: 0 });
  await reloadsSettled();
}

/** Every reload of config.json the watcher or the reload door started has ended: background work the server holds by its kind. */
const reloadsSettled = () => backgroundSettled({ kind: 'config-reload' }, { what: 'the config reloads', timeout: 5000 });

/** Hold the background flush's next temp-file write until released. */
function holdFlushWrite() {
  const original = fs.promises.writeFile;
  let release;
  const gate = new Promise(r => { release = r; });
  let reached = false;
  fs.promises.writeFile = async function held(target, ...rest) {
    if (String(target).endsWith('.async.tmp')) {
      reached = true;
      fs.promises.writeFile = original;
      await gate;
    }
    return original.call(this, target, ...rest);
  };
  return {
    reached: async () => { for (let i = 0; i < 500 && !reached; i++) await turn(); return reached; },
    release: () => release(),
    restore: () => { fs.promises.writeFile = original; release(); },
  };
}

before(async () => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(baseConfig(), null, 2), 'utf8');
  fs.chmodSync(CONFIG_PATH, 0o600);
  fs.watchFile = (_file, _opts, fn) => { listener = fn; };
  fs.unwatchFile = () => {};
  loader = await import('../../server/dist/config/loader.js');
  loader.loadConfig();
  loader.startConfigWatcher(async () => {
    if (reloadGate) await reloadGate;
    reloads++;
    loader.reloadConfig();
    const step = afterRead;
    afterRead = null;
    step?.();
  }, 50);
  assert.equal(typeof listener, 'function', 'the watcher registered no poll listener');
});

after(() => {
  loader?.stopConfigWatcher();
  fs.watchFile = realWatchFile;
  fs.unwatchFile = realUnwatchFile;
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await loader.flushConfig();
  loader.saveConfig(baseConfig());
  loader.reloadConfig();
  reloads = 0;
  reloadGate = null;
  afterRead = null;
});

describe('an edit to config.json beside a server write', () => {
  it('a synchronous save of a config the server already held keeps the edit on disk, and the watcher reloads it', async () => {
    const held = loader.getConfig();
    editByHand(c => { c.spaces[0].label = 'Relabelled Before A Later Write'; });
    held.instanceLabel = 'server';
    loader.saveConfig(held);
    const disk = readDisk();
    assert.equal(disk.spaces[0].label, 'Relabelled Before A Later Write',
      'the server\'s save erased an edit made on disk after the server last read the file');
    assert.equal(disk.instanceLabel, 'server', 'the server\'s own change is not on disk');
    await poll();
    assert.equal(reloads, 1, 'the watcher took the merged file as the server\'s own and did not reload it');
    assert.equal(loader.getConfig().spaces[0].label, 'Relabelled Before A Later Write', 'the running config does not hold the edit');
  });

  it('a background flush whose temp file was written before the edit keeps the edit, and the watcher reloads it', async () => {
    const hold = holdFlushWrite();
    try {
      const held = loader.getConfig();
      held.instanceLabel = 'background';
      loader.saveConfigSoon(held);
      assert.ok(await hold.reached(), 'the flush never wrote its temp file');
      editByHand(c => { c.spaces[0].label = 'Edited During The Flush'; });
      hold.release();
      await loader.flushConfig();
    } finally {
      hold.restore();
    }
    const disk = readDisk();
    assert.equal(disk.spaces[0].label, 'Edited During The Flush', 'the background flush erased an edit that landed while it wrote');
    assert.equal(disk.instanceLabel, 'background', 'the flush\'s own change is not on disk');
    await poll();
    assert.equal(reloads, 1, 'the flush recorded the merged file as its own, so the watcher did not reload it');
    assert.equal(loader.getConfig().spaces[0].label, 'Edited During The Flush');
  });

  it('a change seen while a write of ours is in flight is judged again once that write lands', async () => {
    const hold = holdFlushWrite();
    try {
      const held = loader.getConfig();
      held.instanceLabel = 'in flight';
      loader.saveConfigSoon(held);
      assert.ok(await hold.reached(), 'the flush never wrote its temp file');
      editByHand(c => { c.spaces[0].label = 'Edited While In Flight'; });
      await poll();
      assert.equal(reloads, 0, 'the watcher reloaded while a write of ours was in flight, dropping the change waiting to be flushed');
      hold.release();
      await loader.flushConfig();
    } finally {
      hold.restore();
    }
    for (let i = 0; i < 500 && reloads === 0; i++) await turn();
    await reloadsSettled();
    assert.equal(reloads, 1, 'the change skipped while a write of ours was in flight was never judged again: the edit waits for the next change to the file');
    assert.equal(loader.getConfig().spaces[0].label, 'Edited While In Flight');
    assert.equal(loader.getConfig().instanceLabel, 'in flight', 'the reload dropped the change the flush wrote');
  });

  it('a save in the gap between the watcher claiming an edit and its reload running keeps the edit', async () => {
    let open;
    reloadGate = new Promise(r => { open = r; });
    editByHand(c => { c.spaces[0].label = 'Claimed Not Yet Reloaded'; });
    listener({ mtimeMs: Date.now() }, { mtimeMs: 0 });
    const held = loader.getConfig();
    held.instanceLabel = 'in the gap';
    loader.saveConfig(held);
    const disk = readDisk();
    open();
    await reloadsSettled();
    assert.equal(disk.spaces[0].label, 'Claimed Not Yet Reloaded', 'a save before the watcher\'s reload ran erased the edit the watcher had claimed');
    assert.equal(loader.getConfig().spaces[0].label, 'Claimed Not Yet Reloaded');
    assert.equal(loader.getConfig().instanceLabel, 'in the gap');
  });

  it('a background flush whose copy is older than a reload writes a new copy: the edit that the reload took in stays, and so does the change it flushes', async () => {
    const hold = holdFlushWrite();
    try {
      loader.saveConfigSoon(loader.getConfig());
      assert.ok(await hold.reached(), 'the flush never wrote its temp file');
      editByHand(c => { c.spaces[0].label = 'Taken In By A Reload'; });
      loader.reloadConfig();
      loader.getConfig().instanceLabel = 'still to be flushed';
      hold.release();
      await backgroundSettled({ kind: 'config-flush' }, { what: 'the flush that a reload overtook', timeout: 5000 });
    } finally {
      hold.restore();
    }
    const disk = readDisk();
    assert.equal(disk.spaces[0].label, 'Taken In By A Reload', 'the flush put a copy from before the reload over the edit that the reload had taken in');
    assert.equal(disk.instanceLabel, 'still to be flushed', 'the flush dropped the change it was asked to write');
  });

  /** Two edits, the second one after the reload of the first has read the file and before that reload has ended. */
  async function editTwiceInOneReload() {
    afterRead = () => editByHand(c => { c.spaces[0].label = 'Edited During The Reload'; });
    editByHand(c => { c.spaces[0].label = 'First Edit'; });
    await poll();
    assert.equal(loader.getConfig().spaces[0].label, 'First Edit', 'fixture: the first reload read the second edit');
    assert.equal(readDisk().spaces[0].label, 'Edited During The Reload', 'fixture: the second edit is not on disk');
  }

  it('an edit that lands while a reload is still at work is reloaded by the next poll', async () => {
    await editTwiceInOneReload();
    await poll();
    assert.equal(loader.getConfig().spaces[0].label, 'Edited During The Reload',
      'the end of the reload recorded a file that it had not read, so the watcher takes the edit for the server\'s own');
    assert.equal(reloads, 2);
  });

  it('an edit that lands while a reload is still at work is kept by a save that comes before the next poll', async () => {
    await editTwiceInOneReload();
    const held = loader.getConfig();
    held.instanceLabel = 'right after the reload';
    loader.saveConfig(held);
    assert.equal(readDisk().spaces[0].label, 'Edited During The Reload', 'the save erased an edit that no reload had read');
    assert.equal(readDisk().instanceLabel, 'right after the reload', 'the server\'s own change is not on disk');
  });

  it('a background flush is held from the moment it is asked for: a wait made right away finds it, and the flush has landed once the wait ends', async () => {
    const held = loader.getConfig();
    held.instanceLabel = 'asked just now';
    loader.saveConfigSoon(held);
    const { backgroundWorkInFlight } = await import('../../server/dist/util/background-work.js');
    assert.deepEqual(backgroundWorkInFlight({ kind: 'config-flush' }).map(j => j.key), [null],
      'the flush registered only after its turn of the loop: a wait made right after the ask answered before the work existed');
    await backgroundSettled({ kind: 'config-flush' }, { what: 'the config flush asked just now', timeout: 5000 });
    assert.equal(readDisk().instanceLabel, 'asked just now', 'the wait ended before the flush landed');
  });

  it('a foreign file that does not parse is kept aside and named in the log, and the server\'s copy is written', async () => {
    const half = '{\n  "instanceId": "test-instance",\n  "spaces": [\n';
    fs.writeFileSync(CONFIG_PATH, half, 'utf8');
    const held = loader.getConfig();
    held.instanceLabel = 'after a half file';
    const { lines } = await logLinesDuring(() => loader.saveConfig(held));
    const aside = fs.readdirSync(dir).filter(f => f.startsWith('config.json.unmerged-'));
    assert.equal(aside.length, 1, `no copy of the half-written file was kept beside config.json (files: ${fs.readdirSync(dir).join(', ')})`);
    assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), half, 'the copy kept aside is not the file the other hand wrote');
    assert.ok(lines.some(l => l.includes('WARN') && l.includes(aside[0])), `no warn line names the copy kept aside: ${JSON.stringify(lines)}`);
    assert.equal(readDisk().instanceLabel, 'after a half file', 'the server\'s copy was not written');
    fs.rmSync(path.join(dir, aside[0]));
  });
});
