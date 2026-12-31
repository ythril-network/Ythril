/**
 * An edit of `config.json` that a call of the loader took in owes ONE reload, and only a process that watches the file owes any.
 *
 * ## The rule
 *
 * `reloadConfig` reads the file for many callers. When it takes in a version that another hand wrote, a space that the version adds is closed until
 * somebody asked it, and the reload that asks has to come by itself. That reload reads the file with the same function, so it must not owe the next
 * one; and a script or a test that loads the settings file watches nothing, so nothing is owed there and no space is closed there. A process that is
 * shutting down has stopped watching: a space it takes in late is closed, and no reload starts any more.
 *
 * ## What it leaves out
 *
 * Whether a closed space is asked and served, which needs a database (`a-space-added-by-hand-is-closed-until-it-was-asked-db`). Here the reload is a
 * counter that reads the file, so a reload that never ends is seen as a number.
 *
 * Requires a prior `npm run build` in server/.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-owed-reload-'));
const CONFIG = path.join(dir, 'config.json');
// Read when the loader is first imported.
process.env['CONFIG_PATH'] = CONFIG;

const [realWatch, realUnwatch] = [fs.watchFile, fs.unwatchFile];
const disk = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const row = (id, over = {}) => ({ id, label: id, folders: [], ...over });
let loader, gate, reloads = 0;

/** Another hand changes the file in place. */
function edit(change) { const file = disk(); change(file); fs.writeFileSync(CONFIG, JSON.stringify(file, null, 2), { mode: 0o600 }); }
const relabel = (label) => loader.mutateConfig(cfg => { cfg.instanceLabel = label; });
/** Every reload that was owed has run, the ones that a reload owed in turn as well. */
async function settled() {
  for (let turn = 0; turn < 20; turn++) {
    await backgroundSettled({ kind: 'config-reload' }, { what: 'the reloads that were owed', timeout: 5_000 });
    await new Promise(r => setImmediate(r));
  }
}
const codeOf = (id) => { try { gate.assertSpaceTakesWrites(id); return null; } catch (err) { return err.code ?? err.message; } };
const markOf = (id) => loader.getConfig().spaces.find(s => s.id === id).completeLinkage;

describe('an edit that a call of the loader took in', () => {
  before(async () => {
    fs.writeFileSync(CONFIG, JSON.stringify({ instanceId: 'owed-reload', instanceLabel: 'base', spaces: [row('served', { completeLinkage: true })], tokens: [], networks: [] }), { mode: 0o600 });
    fs.watchFile = () => {};
    fs.unwatchFile = () => {};
    loader = await import('../../server/dist/config/loader.js');
    gate = await import('../../server/dist/spaces/space-write-gate.js');
    loader.loadConfig();
  });
  after(() => {
    loader?.stopConfigWatcher();
    Object.assign(fs, { watchFile: realWatch, unwatchFile: realUnwatch });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('closes no space in a process that never watched the file, such as a script', async () => {
    edit(file => file.spaces.push(row('for-a-script', { completeLinkage: true })));
    relabel('a script');
    assert.equal(codeOf('for-a-script'), null);
    assert.equal(markOf('for-a-script'), true, 'a script reads a row without the mark that the file gives it');
    await settled();
    assert.equal(reloads, 0);
  });

  it('owes exactly one reload in a process that watches it, however many writes took it in, and none for a write of the server alone', async () => {
    loader.startConfigWatcher(() => { reloads++; loader.reloadConfig(); }, 50);
    relabel('a write of the server alone');
    loader.reloadConfig();
    await settled();
    assert.equal(reloads, 0, 'a write of the server alone was reloaded');

    edit(file => file.spaces.push(row('taken-in', { completeLinkage: true })));
    relabel('one');
    relabel('two');
    assert.equal(codeOf('taken-in'), 'space_being_checked', 'the added space takes writes before anybody asked it');
    assert.equal(markOf('taken-in'), undefined, 'the links of the added space are read before anybody asked it');
    assert.equal(codeOf('served'), null, 'a space that was served before is closed');
    assert.equal(markOf('served'), true, 'a space that was served before lost its mark');
    await settled();
    assert.equal(reloads, 1);
    assert.equal(codeOf('taken-in'), 'space_being_checked', 'a reload that asked nobody opened the space');
    assert.ok(disk().spaces.some(s => s.id === 'taken-in'), 'the added row is not in the file any more');
    assert.equal(disk().instanceLabel, 'two');
  });

  it('keeps the mark of a served space whose row an edit wrote without it', async () => {
    reloads = 0;
    edit(file => { delete file.spaces.find(s => s.id === 'served').completeLinkage; });
    relabel('three');
    assert.equal(markOf('served'), true, 'the links of a served space are not read any more');
    assert.equal(codeOf('served'), null);
    await settled();
    assert.equal(reloads, 1);
  });

  it('owes one more reload for an edit that comes in while a reload runs, and none for the edit that this reload reads itself', async () => {
    reloads = 0;
    loader.stopConfigWatcher();
    loader.startConfigWatcher(() => {
      reloads++;
      loader.reloadConfig();
      if (reloads > 1) return;
      edit(file => { file.instanceLabel = 'by hand, during the reload'; });
      loader.mutateConfig(cfg => { cfg.tokens = []; });
    }, 50);
    edit(file => { file.instanceLabel = 'by hand'; });
    loader.mutateConfig(cfg => { cfg.networks = []; });
    await settled();
    assert.equal(reloads, 2);
    assert.equal(loader.getConfig().instanceLabel, 'by hand, during the reload');
  });

  it('owes nothing once the watching stopped, also when the reload was asked for before that, and closes the space all the same', async () => {
    reloads = 0;
    edit(file => file.spaces.push(row('late', { completeLinkage: true })));
    relabel('just before the stop');
    loader.stopConfigWatcher();
    await settled();
    assert.equal(reloads, 0, 'a reload began after the watching had stopped');
    assert.equal(codeOf('late'), 'space_being_checked', 'a space that nobody asked takes writes while the server stops');

    edit(file => file.spaces.push(row('later', { completeLinkage: true })));
    relabel('after the stop');
    await settled();
    assert.equal(reloads, 0);
    assert.equal(codeOf('later'), 'space_being_checked');
  });

  it('judges the file as the watching begins: an edit that nobody read is reloaded, and an unchanged file is not', async () => {
    const begin = () => loader.startConfigWatcher(() => { reloads++; loader.reloadConfig(); }, 50);
    // What the cases above left owed is paid first, so that the reload counted below can come from the look at the file alone.
    begin();
    await settled();
    loader.stopConfigWatcher();

    reloads = 0;
    begin();
    await settled();
    assert.equal(reloads, 0, 'a file that nobody changed was reloaded when the watching began');
    loader.stopConfigWatcher();

    edit(file => file.spaces.push(row('unread', { completeLinkage: true })));
    begin();
    await settled();
    assert.equal(reloads, 1, 'an edit that nobody had read was taken for known when the watching began');
    assert.equal(codeOf('unread'), 'space_being_checked');
  });
});
