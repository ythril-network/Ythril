/**
 * The row a boot drops for a repeated space id is kept beside config.json encrypted at rest when config.json is (Q-1122, challenge F5).
 *
 * ## What it prevents
 *
 * The side file `config.json.duplicate-spaces-<content hash>` holds a space row as config.json holds it: its label, its purpose, its meta. With a
 * master secret configured config.json is an envelope on disk; a side file written as plain JSON beside it would put that content on disk in
 * the clear, which the at-rest encryption exists to prevent. The side file is written through the loader's state-file encoder, so it is an
 * envelope whenever config.json is one, and it decrypts with the same secret.
 *
 * ## Cases
 *
 *  1. An encrypted config.json holding `secret-twice` twice boots with one row; the side file is an envelope that does not carry the dropped
 *     row's purpose in the clear, and decrypts to text that carries it.
 *
 * Red at d03b04db8: the boot keeps both rows and writes no side file.
 *
 * Run: node --test testing/standalone/a-dropped-space-row-is-kept-encrypted-when-the-config-is.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-boot-repeat-encrypted-q1122-');
// Set before the loader is imported: this file's whole process runs with at-rest encryption on.
process.env['YTHRIL_MASTER_KEY'] = crypto.randomBytes(32).toString('base64');
const FILE = process.env['CONFIG_PATH'];
const SIDE = 'config.json.duplicate-spaces-';
const PURPOSE = 'the second row of secret-twice';

describe('a dropped space row is kept encrypted when config.json is', () => {
  let loader, secretbox;
  before(async () => {
    fs.writeFileSync(FILE, JSON.stringify({
      instanceId: 'boot-repeat-encrypted', instanceLabel: 'self', tokens: [], networks: [],
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: 'secret-twice', label: 'First', folders: [] },
        { id: 'secret-twice', label: 'Second', folders: [], meta: { purpose: PURPOSE } },
      ],
    }, null, 2), { mode: 0o600 });
    loader = await import('../../server/dist/config/loader.js');
    secretbox = await import('../../server/dist/config/secretbox.js');
    loader.migrateStateFilesAtRest();   // the boot's own step: config.json becomes an envelope before it is loaded
    assert.equal(secretbox.isEnvelope(fs.readFileSync(FILE, 'utf8')), true, 'fixture: config.json is not encrypted at rest');
  });
  after(async () => {
    await loader?.flushConfig();
    delete process.env['YTHRIL_MASTER_KEY'];
    removeInstanceDir(dir);
  });

  it('1. the boot keeps one row, and the side file is an envelope holding the dropped row', () => {
    loader.loadConfig();
    const rows = loader.getConfig().spaces.filter(s => s.id === 'secret-twice');
    assert.deepEqual(rows.map(s => s.label), ['First'], `the rows of secret-twice in memory: ${JSON.stringify(rows)}`);
    const side = fs.readdirSync(dir).filter(n => n.startsWith(SIDE));
    assert.equal(side.length, 1, `want one side file beside config.json, found ${JSON.stringify(side)}`);
    const raw = fs.readFileSync(path.join(dir, side[0]), 'utf8');
    assert.equal(secretbox.isEnvelope(raw), true, 'the side file is not encrypted although config.json is');
    assert.equal(raw.includes(PURPOSE), false, 'the side file carries the dropped row\'s purpose in the clear');
    const plain = secretbox.decryptEnvelope(raw, secretbox.resolveMasterSecret());
    assert.ok(plain.includes(PURPOSE), 'the side file, decrypted, does not hold the dropped row');
    assert.equal(secretbox.isEnvelope(fs.readFileSync(FILE, 'utf8')), true, 'the healed config.json is no longer encrypted');
  });
});
