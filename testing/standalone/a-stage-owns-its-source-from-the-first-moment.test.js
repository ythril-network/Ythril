/**
 * A stage owns its source from the moment it is handed over: `stageStored` (`server/src/files/stored-bytes.ts`), the one door every arriving file's
 * bytes go through.
 *
 * ## The defect it prevents
 *
 * The stage makes its temporary file first and reads afterwards. A source is a stream somebody else feeds, so it can fail at any moment. What it
 * fails with belongs to the caller of the stage, whenever it fails.
 *
 * ## What is held
 *
 * - A source that fails before the stage reads it rejects the stage with that failure, and no temporary file is left.
 * - When the temporary file cannot be made, the caller gets that failure and not the source's, and the source is closed: what it reads from is not
 *   held open for nobody.
 * - A whole source is stored as it is: its bytes, their number and their hash.
 *
 * "Heard" is asked of the process: the runner fails a case during which an error went unheard.
 *
 * No database. Run: node --test testing/standalone/a-stage-owns-its-source-from-the-first-moment.test.js   (requires a prior `npm run build:server`)
 */
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

describe('a stage owns its source from the first moment', () => {
  let root; let stored;
  before(async () => { stored = await import('../../server/dist/files/stored-bytes.js'); });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-stage-source-'));
    process.env['DATA_ROOT'] = root;
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const target = () => path.join(root, 'files', 'general', 'arriving.bin');
  const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  /** A source that is open and has delivered nothing yet. */
  const silent = () => new Readable({ read() { /* what it reads from has not sent anything */ } });
  /** The folder of the temporary files cannot be made: a file has its name. */
  const blockTheTemporaryFolder = () => fs.writeFileSync(stored.storedTmpDir(), 'in the way');

  it('a source that fails before it is read rejects the stage with its own failure, and nothing is left behind', async () => {
    const source = silent();
    const stage = stored.stageStored(target(), source);
    source.destroy(new Error('the source failed'));
    await assert.rejects(stage, /the source failed/);
    assert.deepEqual(filesUnder(root), []);
  });

  it('a temporary file that cannot be made is the failure the caller gets, and the source is closed', async () => {
    blockTheTemporaryFolder();
    const source = silent();
    await assert.rejects(stored.stageStored(target(), source), { code: 'EEXIST' });
    assert.equal(source.destroyed, true, 'the source is still open, and nobody is left to read it');
  });

  it('a source that fails while the temporary file cannot be made is heard too, and the caller still gets the failure of the file', async () => {
    blockTheTemporaryFolder();
    const source = silent();
    // A plain listener for `close` and not `events.once`, which listens to `error` as well and would hear what the stage has to hear.
    const closed = new Promise((resolve) => { source.on('close', resolve); });
    const stage = stored.stageStored(target(), source);
    source.destroy(new Error('the source failed as well'));
    await assert.rejects(stage, { code: 'EEXIST' });
    await closed;
  });

  it('a whole source is stored as it is: its bytes, their number and their hash', async () => {
    const bytes = crypto.randomBytes(300_000);
    const parts = [bytes.subarray(0, 1), bytes.subarray(1, 70_000), bytes.subarray(70_000)];
    const staged = await stored.stageStored(target(), Readable.from(parts));
    assert.equal(staged.size, bytes.length);
    assert.equal(staged.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
    assert.equal(await stored.commitStaged(target(), staged), true);
    assert.ok((await stored.readStored(target())).equals(bytes), 'the stored bytes are not the bytes of the source');
    assert.deepEqual(filesUnder(root), ['arriving.bin']);
  });
});
