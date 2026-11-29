/**
 * A file write's new bytes wait OUTSIDE the tree until the row that names them committed, and a staged file that is never committed is
 * discarded by its holder or swept at boot (bundle-380, Q-979).
 *
 * ## The defect this holds
 *
 * Every door that writes a file (REST whole and chunked upload, MCP `write_file`, a peer's push, the conversation ingest) wrote the new bytes
 * into the tree and the row second. A row write that lost its race then left new bytes under the old row, and the 409 had to say "the new bytes
 * of the file were stored". The doors now stage (`stageFileBytes`, `stageAssembledChunks`) and `recordStoredFile` commits after the row write.
 *
 * ## The rule
 *
 * 1. `commitStaged` whose `stillValid` answers false renames nothing: the old bytes stay, the staged file stays its holder's, and `discard()`
 *    empties the temp area.
 * 2. A crash residue (staged, never committed) is removed by the boot sweep `sweepStoredTmp`, and the tree is untouched.
 * 3. `RecordWriteRaceLost` has one sentence, "nothing was written", whatever it is constructed with, and no `withBytesStored`.
 * 4. Static: `files/store-file.ts` imports no writer that puts bytes into the tree (`writeFileBytes`, `writeStored`, `pipeToStored`),
 *    `recordStoredFile` takes a staged file and no bare size and hash, and every caller of it in the server code (derived from the tracked
 *    sources) hands it a value one of the stage functions returned in that caller. This is the lint the defect buys: a door that wrote the bytes
 *    first and recorded them second cannot be written against this signature.
 *
 * ## Seen red
 *
 * On 071d2481c: 1 and 2 pass (they hold the existing stage, commit and sweep the fix builds on); 3 fails on the bytes-stored sentence; 4 fails on
 * `store-file.ts` importing `writeFileBytes`.
 *
 * Run: node --test testing/standalone/a-staged-file-write-is-committed-or-swept.test.js  (a server build)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { stripComments } from './_strip-comments.mjs';
import { readTrackedSources, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b380-'));
process.env['DATA_ROOT'] = root;
const filesDir = path.join(root, 'files', 'general');
fs.mkdirSync(filesDir, { recursive: true });

let stored, errors;
before(async () => {
  stored = await import('../../server/dist/files/stored-bytes.js');
  errors = await import('../../server/dist/util/errors.js');
});
after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });

const tmpEntries = () => { try { return fs.readdirSync(stored.storedTmpDir()).filter(n => n.endsWith('.tmp')); } catch { return []; } };

describe('a staged file write is committed or swept', () => {
  it('commitStaged whose stillValid answers false renames nothing, and the holder\'s discard empties the temp area', async () => {
    const abs = path.join(filesDir, 'kept.txt');
    fs.writeFileSync(abs, 'old');
    const staged = await stored.stageStored(abs, Readable.from([Buffer.from('new bytes')]));
    assert.equal(tmpEntries().length, 1, 'fixture: the stage left no temp file');
    const committed = await stored.commitStaged(abs, staged, { stillValid: async () => false });
    assert.equal(committed, false, 'a commit whose re-check failed answered true');
    assert.equal(fs.readFileSync(abs, 'utf8'), 'old', 'a commit whose re-check failed replaced the stored bytes');
    assert.equal(tmpEntries().length, 1, 'the staged file was taken from its holder before it decided');
    await staged.discard();
    assert.deepEqual(tmpEntries(), [], 'discard left the staged file');
  });

  it('a crash residue, staged and never committed, is removed by the boot sweep, and the tree is untouched', async () => {
    const abs = path.join(filesDir, 'swept.txt');
    fs.writeFileSync(abs, 'old');
    await stored.stageStored(abs, Readable.from([Buffer.from('never committed')]));
    assert.equal(tmpEntries().length, 1, 'fixture: the stage left no temp file');
    const removed = await stored.sweepStoredTmp();
    assert.equal(removed, 1, 'the sweep removed another count than the one residue');
    assert.deepEqual(tmpEntries(), [], 'the sweep left the residue');
    assert.equal(fs.readFileSync(abs, 'utf8'), 'old', 'the sweep touched the tree');
  });

  it('RecordWriteRaceLost says nothing was written, however it is built, and has no bytes-stored form', () => {
    for (const err of [new errors.RecordWriteRaceLost('p', 3), new errors.RecordWriteRaceLost('p', 3, true)]) {
      assert.match(err.message, /nothing was written/, `a lost race says otherwise: ${err.message}`);
      assert.doesNotMatch(err.message, /were stored/);
    }
    assert.equal('withBytesStored' in errors.RecordWriteRaceLost.prototype, false, 'the bytes-stored form is still there for a door to reach for');
  });

  it('static: the record step takes a staged file, and every door hands it one it staged', () => {
    const storeFile = stripComments(fs.readFileSync(path.join(REPO_ROOT, 'server/src/files/store-file.ts'), 'utf8'));
    const imports = [...storeFile.matchAll(/import\s*\{([^}]*)\}\s*from/g)].flatMap(m => m[1].split(',').map(s => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]));
    assert.ok(imports.length >= 5, `fixture: only ${imports.length} import(s) read from store-file.ts`);
    for (const writer of ['writeFileBytes', 'writeStored', 'pipeToStored']) {
      assert.ok(!imports.includes(writer), `store-file.ts imports ${writer}: a writer that puts bytes into the tree before the row is written`);
    }

    const sig = storeFile.match(/export async function recordStoredFile\(([\s\S]*?)\)\s*:/);
    assert.ok(sig, 'store-file.ts has no exported recordStoredFile');
    const params = sig[1];
    assert.doesNotMatch(params, /\bsizeBytes\s*:|\bsha256\s*:/, `recordStoredFile takes a bare size or hash, so a caller can record bytes it wrote itself: (${params.trim()})`);
    const typed = params.match(/\bstaged\s*:\s*(\w+)/);
    assert.ok(typed, `recordStoredFile takes no staged file: (${params.trim()})`);
    const files = stripComments(fs.readFileSync(path.join(REPO_ROOT, 'server/src/files/files.ts'), 'utf8'));
    const decl = files.match(new RegExp(`export (?:interface|type) ${typed[1]}\\b[^{]*\\{([^}]*)\\}`));
    assert.ok(decl && /\bStagedStoredFile\b/.test(decl[1]), `the staged file type ${typed[1]} does not carry a StagedStoredFile (files/files.ts)`);

    const callers = readTrackedSources(SERVER_CODE_ROOTS)
      .map(({ file, text }) => ({ file, text: stripComments(text) }))
      .filter(({ file, text }) => file !== 'server/src/files/store-file.ts' && /\brecordStoredFile\(/.test(text));
    assert.ok(callers.length >= 1, 'no caller of recordStoredFile was found in the server code: the derivation is broken');
    for (const { file, text } of callers) {
      for (const call of text.matchAll(/\brecordStoredFile\(\s*([^,]+),\s*([^,]+),\s*([\w.]+)/g)) {
        const arg = call[3].split('.')[0];
        assert.match(text, new RegExp(`\\b${arg}\\s*=\\s*await\\s+stage(?:FileBytes|AssembledChunks)\\(`),
          `${file} hands recordStoredFile '${call[3]}', which no stage function returned there: bytes it wrote into the tree first`);
      }
    }
  });
});
