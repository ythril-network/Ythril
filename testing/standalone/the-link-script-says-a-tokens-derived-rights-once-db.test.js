/**
 * A run of `links:convert` says at most once that it derived rights for tokens, although it reads the settings file again before every record.
 *
 * ## The rule
 *
 * A token without `rights` gets them in memory wherever the file is read, and the reader says so. A read that derives for no token the read before
 * it did not derive for says nothing: the script reads the file again before each record and saves no settings, so it would say the same thing
 * once per record around its result. A start says it, and so does a reload that brings a further older token.
 *
 * Run: `node --test testing/standalone/the-link-script-says-a-tokens-derived-rights-once-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { runScript } from './_run-script.mjs';
import { REPO_ROOT } from './_sources.mjs';

const skip = await mongoSkipReason();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-said-once-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'convert-links.mjs');
const SPACE = 'saidonce';
const SAID = /Derived a rights matrix/g;

const token = (id) => ({ id, name: id, hash: 'made-up-hash', prefix: `made-up-${id}`, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: null, admin: true });
const configure = (tokens) => fs.writeFileSync(CONFIG_PATH, JSON.stringify({
  instanceId: 'said-once', instanceLabel: 'test', networks: [], tokens, spaces: [{ id: SPACE, label: SPACE, folders: [] }],
}), { mode: 0o600 });

describe('the derived rights of older tokens are said once', () => {
  after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('links:convert <space> over several file records says it once', { skip }, async () => {
    const mongo = await openTestMongo('saidonce');
    try {
      await mongo.getDb().collection(`${SPACE}_files`).insertMany(
        [1, 2, 3, 4, 5].map(n => ({ _id: `f${n}.md`, spaceId: SPACE, path: `f${n}.md`, tags: [] })));
      configure([token('older')]);
      const r = runScript(SCRIPT, [SPACE], { env: { CONFIG_PATH } });
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /file seqs stamped 5/, r.out);
      assert.equal(r.out.match(SAID)?.length, 1, r.out);
    } finally {
      await closeTestMongo();
    }
  });

  describe('in one process', () => {
    let loader;
    const said = [];
    const { log } = console;
    before(async () => {
      console.log = (...args) => { said.push(args.join(' ')); };
      loader = await import('../../server/dist/config/loader.js');
    });
    after(() => { console.log = log; });
    const saidBy = (read) => { said.length = 0; read(); return said.join('\n').match(SAID)?.length ?? 0; };

    it('control: a start says it, and so does a reload that brings a further older token', () => {
      configure([token('older')]);
      assert.equal(saidBy(() => loader.loadConfig()), 1);
      configure([token('older'), token('further')]);
      assert.equal(saidBy(() => loader.reloadConfig()), 1);
    });

    it('control: an older file put back after one without older tokens is said again', () => {
      configure([]);
      loader.reloadConfig();
      configure([token('older')]);
      assert.equal(saidBy(() => loader.reloadConfig()), 1);
    });
  });
});
