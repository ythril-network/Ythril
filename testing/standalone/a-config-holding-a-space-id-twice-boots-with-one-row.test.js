/**
 * A config.json that holds one space id twice boots with one row per id: the first row is kept, the dropped row is kept beside the file, a
 * line names the id, and the healed file is saved at once (Q-1122, design (a) and (b), Alternative ruling, challenge F5, vet S3).
 *
 * ## What it prevents
 *
 * `loadConfig` (`server/src/config/loader.ts`) never asked whether a space id was configured twice. Such a file (a hand edit, a second
 * process, a reorder that named one id twice) served two rows under one id: every `find()`-first write changed only the first, every tool
 * schema carried the id twice in its enum and every tool call failed. The load now passes the list through `oneRowPerSpaceId`
 * (`server/src/config/space-rows-by-id.ts`, pure, the first row kept) as the first step of `applyConfigOverlays`, writes the dropped rows to
 * `config.json.duplicate-spaces-<content hash>` (so a dropped row's own fields survive on disk), names the id in a line, and saves the healed
 * file at once. The boot never refuses: a refusal would bring the outage back.
 *
 * ## Cases
 *
 *  1. `oneRowPerSpaceId` and the boot: one row of `twice` in memory (the first), the side file holds the second row's fields, a line names
 *     `twice`, and config.json on disk already holds `twice` once (case 1 also asks the pure function, after the boot's behaviour).
 *  2. A second boot over the same file content (the same duplicate written again) writes no second side file: the name is the content's
 *     hash (F5).
 *  3. A side-file write that fails does not stop the boot: the load returns one row, and config.json is still healed (F5).
 *  4. A config.json the process cannot write (the heal's save refused): the boot goes on with one row in memory, and the next boot, once the
 *     file can be written, heals it on disk (S3).
 *  5. Of a real space and a pre-6.0 proxy (a row with a filled `proxyFor`) under one id the real space is kept, whichever stands first: a
 *     kept proxy would be turned into a view at the same boot, its id retired, and the space with its data would be gone from the instance.
 *
 * Red at d03b04db8: every boot keeps both rows of `twice` in memory and on disk, and writes no side file.
 *
 * Run: node --test testing/standalone/a-config-holding-a-space-id-twice-boots-with-one-row.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { refuseWrites } from './_refused-writes.mjs';

const dir = tempInstanceDir('ythril-boot-repeat-q1122-');
const FILE = process.env['CONFIG_PATH'];
const SIDE = 'config.json.duplicate-spaces-';
const FIRST = { id: 'twice', label: 'Twice first', folders: [], meta: { purpose: 'the first row of twice' } };
const SECOND = { id: 'twice', label: 'Twice second', folders: [], meta: { purpose: 'the second row of twice' } };

/** The file as a hand left it: `twice` twice, the first row first. `variant` changes the content (and so its hash) without changing the rows. */
function writeRepeated(variant = 'one') {
  fs.writeFileSync(FILE, JSON.stringify({
    instanceId: `boot-repeat-${variant}`, instanceLabel: 'self', tokens: [], networks: [],
    spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, FIRST, { id: 'other', label: 'Other', folders: [] }, SECOND],
  }, null, 2), { mode: 0o600 });
}
const sideFiles = () => fs.readdirSync(dir).filter(n => n.startsWith(SIDE));
const removeSideFiles = () => { for (const n of sideFiles()) fs.rmSync(path.join(dir, n), { force: true }); };
const rowsInMemory = (loader) => loader.getConfig().spaces.filter(s => s.id === 'twice');
const rowsOnDisk = () => JSON.parse(fs.readFileSync(FILE, 'utf8')).spaces.filter(s => s.id === 'twice');

describe('a config.json holding a space id twice boots with one row', () => {
  let loader, lines = [], unsubscribe;
  before(async () => {
    loader = await import('../../server/dist/config/loader.js');
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    unsubscribe = subscribeLogLines((l) => { lines.push(String(l)); });
  });
  beforeEach(async () => {
    await loader.flushConfig();
    removeSideFiles();
    lines = [];
  });
  after(async () => {
    unsubscribe?.();
    await loader?.flushConfig();
    removeInstanceDir(dir);
  });

  it('1. the boot keeps the first row, keeps the second beside config.json, names the id, and saves the healed file at once', async () => {
    writeRepeated('one');
    assert.doesNotThrow(() => loader.loadConfig(), 'a repeated space id refused the boot');
    assert.deepEqual(rowsInMemory(loader).map(s => s.label), ['Twice first'], `the rows of twice in memory: ${JSON.stringify(rowsInMemory(loader))}`);
    assert.deepEqual(loader.getConfig().spaces.map(s => s.id), ['general', 'twice', 'other'], 'the order of the rows kept is not the file\'s');
    assert.deepEqual(rowsOnDisk().map(s => s.label), ['Twice first'], `config.json was not healed at boot: ${JSON.stringify(rowsOnDisk())}`);
    const side = sideFiles();
    assert.equal(side.length, 1, `want one side file beside config.json, found ${JSON.stringify(side)}`);
    const sideText = fs.readFileSync(path.join(dir, side[0]), 'utf8');
    assert.match(sideText, /the second row of twice/, 'the side file does not hold the dropped row\'s own fields');
    assert.doesNotMatch(sideText, /the first row of twice/, 'the side file holds the row that was kept');
    assert.ok(lines.some(l => l.includes('twice')), `no log line names the repeated id: ${JSON.stringify(lines.slice(-10))}`);

    // The pure step the boot runs: the first row per id kept, the rest returned as dropped, the input untouched.
    const { oneRowPerSpaceId } = await import('../../server/dist/config/space-rows-by-id.js');
    const input = [FIRST, { id: 'other', label: 'Other', folders: [] }, SECOND];
    const frozen = JSON.stringify(input);
    const { rows, dropped } = oneRowPerSpaceId(input);
    assert.deepEqual(rows.map(s => [s.id, s.label]), [['twice', 'Twice first'], ['other', 'Other']]);
    assert.deepEqual(dropped.map(s => [s.id, s.label, s.meta?.purpose]), [['twice', 'Twice second', 'the second row of twice']]);
    assert.equal(JSON.stringify(input), frozen, 'oneRowPerSpaceId changed its input');
    const clean = oneRowPerSpaceId([FIRST]);
    assert.deepEqual([clean.rows.map(s => s.label), clean.dropped], [['Twice first'], []], 'a list with no repeated id is not answered as it is');
  });

  it('2. a second boot over the same content writes no second side file', () => {
    writeRepeated('one');
    loader.loadConfig();
    const first = sideFiles();
    assert.equal(first.length, 1, `the first boot wrote ${first.length} side files`);
    writeRepeated('one');   // the same bytes again: a hand restoring the same copy
    loader.loadConfig();
    assert.deepEqual(sideFiles(), first, `a second boot over the same content wrote another side file: ${JSON.stringify(sideFiles())}`);
    assert.deepEqual(rowsInMemory(loader).map(s => s.label), ['Twice first'], 'the second boot kept two rows');
  });

  it('3. a side-file write that fails does not stop the boot, and the file is still healed', () => {
    writeRepeated('three');
    const restore = refuseWrites((p) => path.basename(p).startsWith(SIDE));
    try {
      assert.doesNotThrow(() => loader.loadConfig(), 'a failed side-file write refused the boot');
    } finally { restore(); }
    assert.deepEqual(rowsInMemory(loader).map(s => s.label), ['Twice first'], `the rows of twice in memory: ${JSON.stringify(rowsInMemory(loader))}`);
    assert.deepEqual(rowsOnDisk().map(s => s.label), ['Twice first'], 'config.json was not healed when the side file could not be written');
    assert.deepEqual(sideFiles(), [], 'fixture: the side file was written although its write was refused');
  });

  it('4. a config.json the process cannot write: the boot goes on with one row, and the next boot heals the file', () => {
    writeRepeated('four');
    const restore = refuseWrites((p) => path.resolve(p).startsWith(path.resolve(FILE)) && !path.basename(p).startsWith(SIDE));
    try {
      assert.doesNotThrow(() => loader.loadConfig(), 'a heal whose save was refused refused the boot');
      assert.deepEqual(rowsInMemory(loader).map(s => s.label), ['Twice first'], 'the boot whose heal could not be saved serves two rows');
      assert.equal(rowsOnDisk().length, 2, 'fixture: config.json was written although its write was refused');
    } finally { restore(); }
    loader.loadConfig();   // the next boot, the file writable again
    assert.deepEqual(rowsOnDisk().map(s => s.label), ['Twice first'], 'the next boot did not retry the heal');
  });

  it('5. of a real space and a pre-6.0 proxy under one id the real space is kept, whichever stands first', () => {
    const real = { id: 'twice', label: 'The real space', folders: [], meta: { purpose: 'holds the data' } };
    const proxy = { id: 'twice', label: 'The proxy', folders: [], proxyFor: ['other'] };
    for (const [order, rows] of [['the proxy first', [proxy, real]], ['the space first', [real, proxy]]]) {
      fs.writeFileSync(FILE, JSON.stringify({
        instanceId: 'boot-repeat-five', instanceLabel: 'self', tokens: [], networks: [],
        spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, ...rows, { id: 'other', label: 'Other', folders: [] }],
      }, null, 2), { mode: 0o600 });
      loader.loadConfig();
      assert.deepEqual(rowsInMemory(loader).map(s => s.label), ['The real space'], `${order}: the space with the data left the instance`);
      assert.deepEqual(rowsOnDisk().map(s => s.label), ['The real space'], `${order}: config.json no longer lists the space with the data`);
      assert.ok(!(loader.getConfig().retiredSpaceIds ?? []).includes('twice'), `${order}: the id of a live space was retired`);
    }
  });
});
