/**
 * A config merge whose base or theirs holds one space id twice keeps the other hand's space edits, and the row it drops is kept beside
 * config.json and named in the log (Q-1122, challenge F4, vet S2).
 *
 * ## What it prevents
 *
 * `configFile.replace` (`server/src/config/config-file-identity.ts`) merges three ways when another hand wrote config.json since the server
 * last read it. `mergeConfigEdit` merges the `spaces` list record by record only when every side's ids are unique (`byId` answers null on a
 * repeated id), so a file holding an id twice turned the WHOLE list into one conflict, the server's list was kept, and every space edit the
 * other hand made (a label, a purpose, a space added) was dropped, named only as `spaces` in one warn line. The merge now keeps one row per
 * id on every side first (`oneRowPerSpaceId`, the first row kept), so the other hand's edits merge record by record; a row dropped from
 * theirs or from the result goes to `config.json.duplicate-spaces-<content hash>` beside config.json and to a line naming its id. The audit
 * row of that drop is asserted in `a-config-reload-over-a-repeated-space-id-lists-it-once-db.test.js` (it needs the database).
 *
 * ## Cases
 *
 *  1. theirs holds `mg-alpha` twice and edits `mg-beta`'s label; the server adds `mg-gamma` and saves (`saveConfig`): config.json holds
 *     `mg-alpha` once (the first row), the hand's label of `mg-beta`, and `mg-gamma`; the dropped row is in the side file; a line names
 *     `mg-alpha`.
 *  2. base holds `mb-alpha` twice (`configFileIdentity` directly: the base recorded as read), theirs edits `mb-beta`'s label, ours adds
 *     `mb-gamma`: the merged file holds each id once, the hand's label and `mb-gamma`.
 *
 * Red at d03b04db8: in both, the merge keeps the server's list whole, so the hand's label of beta is lost; case 1 also writes no side
 * file and names no id.
 *
 * Run: node --test testing/standalone/a-config-merge-over-a-repeated-space-id-keeps-the-other-hands-edits.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-merge-repeat-q1122-');
const space = (id, extra = {}) => ({ id, label: id, folders: [], ...extra });
const SIDE = 'config.json.duplicate-spaces-';
const sideFiles = (d) => fs.readdirSync(d).filter(n => n.startsWith(SIDE));
const idsOf = (cfg) => cfg.spaces.map(s => s.id);

describe('a config merge over a repeated space id', () => {
  let loader, lines = [], unsubscribe;
  before(async () => {
    loader = await bootInstance(dir, {
      instanceId: 'merge-repeat',
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, space('mg-alpha', { label: 'Alpha first' }), space('mg-beta')],
    });
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    unsubscribe = subscribeLogLines((l) => { lines.push(String(l)); });
  });
  after(async () => {
    unsubscribe?.();
    await loader?.flushConfig();
    removeInstanceDir(dir);
  });

  it('1. theirs holds an id twice: the hand\'s space edits are kept, the dropped row is kept beside config.json, and its id is named', () => {
    const file = process.env['CONFIG_PATH'];
    // Another hand writes the file: mg-alpha twice (the second row carries its own purpose), and a new label on mg-beta.
    const theirs = JSON.parse(fs.readFileSync(file, 'utf8'));
    const alpha = theirs.spaces.find(s => s.id === 'mg-alpha');
    theirs.spaces.splice(theirs.spaces.indexOf(alpha) + 1, 0, { ...alpha, label: 'Alpha second', meta: { purpose: 'the second row of mg-alpha' } });
    theirs.spaces.find(s => s.id === 'mg-beta').label = 'Beta named by hand';
    fs.writeFileSync(file, JSON.stringify(theirs, null, 2) + '\n'.repeat(3), { mode: 0o600 });
    // The server adds a space of its own and saves: the save meets a file another hand wrote, and merges.
    lines = [];
    const cfg = loader.getConfig();
    cfg.spaces.push(space('mg-gamma'));
    loader.saveConfig(cfg);

    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(written.spaces.find(s => s.id === 'mg-beta')?.label, 'Beta named by hand',
      `the hand's label of mg-beta was dropped by the merge: ${JSON.stringify(written.spaces)}`);
    assert.deepEqual(idsOf(written).filter(id => id === 'mg-alpha'), ['mg-alpha'], `config.json holds mg-alpha ${idsOf(written).filter(id => id === 'mg-alpha').length} times`);
    assert.equal(written.spaces.find(s => s.id === 'mg-alpha').label, 'Alpha first', 'the row kept is not the first');
    assert.ok(idsOf(written).includes('mg-gamma'), 'the server\'s own added space was dropped by the merge');

    const side = sideFiles(dir);
    assert.equal(side.length, 1, `want one side file beside config.json, found ${JSON.stringify(side)}`);
    const sideText = fs.readFileSync(path.join(dir, side[0]), 'utf8');
    assert.match(sideText, /the second row of mg-alpha/, 'the side file does not hold the dropped row\'s own fields');
    assert.ok(lines.some(l => l.includes('mg-alpha')), `no log line names mg-alpha: ${JSON.stringify(lines.slice(-10))}`);
    loader.reloadConfig();   // the merged file is not recorded as ours: take it in, as the watcher would
  });

  it('2. base holds an id twice: the hand\'s space edits are kept and each id is written once', async () => {
    const { configFileIdentity } = await import('../../server/dist/config/config-file-identity.js');
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-merge-base-q1122-'));
    try {
      const file = path.join(own, 'config.json');
      const stat = () => { try { const s = fs.statSync(file); return { mtimeMs: s.mtimeMs, size: s.size, ino: s.ino }; } catch { return null; } };
      const identity = configFileIdentity(file, { decode: (t) => t, encode: (t) => t }, stat);
      const a1 = space('mb-alpha', { label: 'Alpha first' });
      const a2 = space('mb-alpha', { label: 'Alpha second' });
      const base = { instanceId: 'merge-base', spaces: [a1, a2, space('mb-beta')] };
      const baseText = JSON.stringify(base, null, 2);
      fs.writeFileSync(file, baseText);
      identity.record(baseText, stat());
      // Another hand: the repeated row gone, and a new label on mb-beta.
      const theirs = { instanceId: 'merge-base', spaces: [a1, space('mb-beta', { label: 'Beta named by hand' })] };
      fs.writeFileSync(file, JSON.stringify(theirs, null, 2) + '\n'.repeat(5));
      // Ours: one row per id, and a space added.
      const ours = { instanceId: 'merge-base', spaces: [a1, space('mb-beta'), space('mb-gamma')] };
      const oursText = JSON.stringify(ours, null, 2);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, oursText);
      assert.equal(identity.replace(tmp, oursText, stat()), 'merged', 'fixture: the replace did not see the other hand\'s write');
      const written = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual(idsOf(written), ['mb-alpha', 'mb-beta', 'mb-gamma'], `the merged list: ${JSON.stringify(idsOf(written))}`);
      assert.equal(written.spaces[1].label, 'Beta named by hand', `the hand's label of mb-beta was dropped by the merge: ${JSON.stringify(written.spaces)}`);
      assert.equal(written.spaces[0].label, 'Alpha first', 'the row kept is not the first');
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
    }
  });
});
