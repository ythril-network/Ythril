/**
 * A config save writes each space id once, whichever writer runs it: the durable `saveConfig` and the coalesced flush `saveConfigSoon` uses
 * (`writeConfigAsync`) alike (Q-1122, Alternative ruling, design mechanism check).
 *
 * ## What it prevents
 *
 * The two writers serialise the in-memory config apart, and neither asked whether a space id was there twice: a row a writer in this process
 * pushed twice went to disk twice, and the next boot or reload served both. The one-row-per-id step runs in `applyConfigOverlays`, which both
 * writers already pass, so neither can write a repeated id and a writer added later cannot forget it.
 *
 * ## Cases
 *
 *  1. `saveConfig` with `sv-twice` twice in memory writes it once, the first row.
 *  2. `saveConfigSoon` with `sv-soon` twice in memory: once the flush landed, config.json holds it once, the first row.
 *
 * Red at d03b04db8: both writers write the id twice.
 *
 * Run: node --test testing/standalone/a-config-save-writes-each-space-id-once.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-save-repeat-q1122-');
const space = (id, label) => ({ id, label, folders: [] });
const onDisk = (id) => JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8')).spaces.filter(s => s.id === id);

describe('a config save writes each space id once', () => {
  let loader;
  before(async () => {
    loader = await bootInstance(dir, {
      instanceId: 'save-repeat',
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, space('sv-twice', 'first'), space('sv-soon', 'first')],
    });
  });
  after(async () => {
    await loader?.flushConfig();
    removeInstanceDir(dir);
  });

  it('1. saveConfig with an id twice in memory writes it once, the first row', () => {
    const cfg = loader.getConfig();
    cfg.spaces.push(space('sv-twice', 'second'));
    loader.saveConfig(cfg);
    assert.deepEqual(onDisk('sv-twice').map(s => s.label), ['first'], `config.json holds sv-twice as ${JSON.stringify(onDisk('sv-twice'))}`);
  });

  it('2. the coalesced flush with an id twice in memory writes it once, the first row', async () => {
    const cfg = loader.getConfig();
    loader.saveConfigSoon(cfg);
    // Pushed after the ask and before the flush runs: the snapshot the flush serialises holds the id twice, so its own step is what heals it.
    cfg.spaces.push(space('sv-soon', 'second'));
    // The flush is asked on the next turn; one turn later it holds the flush lock, and `flushConfig` waits for it to land.
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await loader.flushConfig();
    assert.deepEqual(onDisk('sv-soon').map(s => s.label), ['first'], `config.json holds sv-soon as ${JSON.stringify(onDisk('sv-soon'))}`);
  });
});
