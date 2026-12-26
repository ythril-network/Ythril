/**
 * The plaintext copy a media job reads from hears every stream it opens: `openPlaintextFile` (`server/src/files/plaintext-file.ts`).
 *
 * ## The defect it prevents
 *
 * The copy joins two files, the stored one and the plaintext beside it, and either can fail to open. What a stream fails with belongs to the caller of
 * the copy, so a stream is opened only where somebody listens to it at once. A stored file that cannot be read back is a failed job for that file and
 * nothing more.
 *
 * ## What is held
 *
 * - A stored file that cannot be read back is refused with its own error, every file that was opened for it is closed again, and the folder is gone. This
 *   is asked of a file under another key and of one that turns out damaged when a part of it is read.
 * - A copy that cannot be made is refused with the error of the copy, the stored file is closed again, and the folder is gone.
 * - A file that can be read gives its own bytes, in a file only this user can open, until it is disposed.
 *
 * "Heard" is asked of every stream at the end of the turn that opened it, before the system has answered: whether an error really comes, and when, is a
 * race the test does not depend on. A stream that was closed again in that turn is asked too.
 *
 * No database. Run: node --test testing/standalone/a-plaintext-copy-hears-every-stream-it-opens.test.js   (requires a prior `npm run build:server`)
 */
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from '../_shared/wait-for.mjs';

const OPENERS = ['createReadStream', 'createWriteStream'];
/** Many times what the streams between the stored file and its copy hold, so a copy that breaks off leaves the stored file read in part. */
const LARGE = 2 * 1024 * 1024;

describe('a plaintext copy hears every stream it opens', () => {
  let root; let stored; let openPlaintextFile; let opened; let unheard;
  const real = Object.fromEntries(OPENERS.map((name) => [name, fs[name]]));

  before(async () => {
    stored = await import('../../server/dist/files/stored-bytes.js');
    ({ openPlaintextFile } = await import('../../server/dist/files/plaintext-file.js'));
  });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-plaintext-copy-'));
    process.env['DATA_ROOT'] = root;
    opened = []; unheard = [];
    useKey(1);
  });
  afterEach(() => {
    Object.assign(fs, real);
    for (const stream of opened) stream.destroy();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** The master key of the instance from here on; another number is another key. */
  const useKey = (n) => {
    process.env['YTHRIL_MASTER_KEY'] = Buffer.alloc(32, n).toString('base64');
    stored.resetStoredKeyCacheForTests();
  };
  /** Store `bytes`, encrypted, and answer where. */
  const store = async (bytes) => {
    const abs = path.join(root, 'files', 'general', 'clip.mp4');
    await stored.writeStored(abs, bytes);
    assert.equal(await stored.isStoredEncrypted(abs), true, 'the file is not encrypted, so no copy would be made');
    return abs;
  };
  /** From here on, note every file stream the server opens, and which of them nobody listened to when its turn ended. */
  const watchStreams = () => {
    for (const name of OPENERS) {
      fs[name] = (...args) => {
        const stream = real[name].apply(fs, args);
        opened.push(stream);
        process.nextTick(() => { if (stream.listenerCount('error') === 0) unheard.push(`${name} ${path.basename(String(args[0]))}`); });
        return stream;
      };
    }
  };
  /** The control of a case: the watch saw the server open the stored file, so the case watches something. */
  const sawTheStoredFile = () => assert.ok(opened.some((stream) => path.basename(String(stream.path)) === 'clip.mp4'), 'the stored file was not seen opening, so this case watches nothing');
  const scratch = () => fs.readdirSync(stored.storedTmpDir());
  const stillOpen = () => opened.filter((stream) => !stream.closed).map((stream) => path.basename(String(stream.path)));
  const allClosed = () => waitFor(() => stillOpen().length === 0, 5_000, 10, () => `still open: ${stillOpen().join(', ')}`, { what: 'every opened file to be closed' });

  it('a stored file that cannot be read back is refused with its own error, and nothing of the copy is left', async () => {
    const abs = await store(crypto.randomBytes(1_000));
    useKey(2);
    watchStreams();
    await assert.rejects(openPlaintextFile(abs, '.mp4'), { name: 'StoredFileUnreadable' });
    assert.deepEqual(unheard, [], 'opened with nobody listening');
    await allClosed();
    assert.deepEqual(scratch(), []);
  });

  it('a stored file that turns out damaged when a part of it is read is refused with its own error, and nothing of the copy is left', async () => {
    const abs = await store(crypto.randomBytes(LARGE));
    const raw = fs.readFileSync(abs);
    raw[1_000] ^= 1;
    fs.writeFileSync(abs, raw);
    watchStreams();
    await assert.rejects(openPlaintextFile(abs, '.mp4'), { name: 'StoredFileUnreadable' });
    sawTheStoredFile();
    assert.deepEqual(unheard, [], 'opened with nobody listening');
    await allClosed();
    assert.deepEqual(scratch(), []);
  });

  it('a copy that cannot be made is refused with the error of the copy, the stored file is closed again, and the folder is gone', async () => {
    const abs = await store(crypto.randomBytes(LARGE));
    watchStreams();
    // A name longer than a file system takes: the system itself refuses to open the copy.
    await assert.rejects(openPlaintextFile(abs, `.${'x'.repeat(300)}`), { code: 'ENAMETOOLONG' });
    sawTheStoredFile();
    assert.deepEqual(unheard, [], 'opened with nobody listening');
    await allClosed();
    assert.deepEqual(scratch(), []);
  });

  it('a file that can be read gives its own bytes, private to this user, until it is disposed', async () => {
    const bytes = crypto.randomBytes(300_000);
    const abs = await store(bytes);
    watchStreams();
    const copy = await openPlaintextFile(abs, '.mp4');
    assert.equal(copy.copied, true);
    assert.equal(copy.size, bytes.length);
    assert.equal(path.extname(copy.path), '.mp4');
    assert.equal(fs.statSync(copy.path).mode & 0o777, 0o600);
    assert.ok(fs.readFileSync(copy.path).equals(bytes), 'the copy does not hold the bytes of the file');
    await allClosed();
    await copy.dispose();
    assert.deepEqual(scratch(), []);
  });
});
