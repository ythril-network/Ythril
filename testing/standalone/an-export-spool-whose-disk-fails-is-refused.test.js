/**
 * An export spool that the disk stops giving back is a failure of the reader, encrypted or not: `plainFrom` in `server/src/sync/export-stream.ts`,
 * through its two exported callers, `indexExportBody` and `readFamilyPages`.
 *
 * ## What is held
 *
 * - A disk error in the middle of the spool rejects the read with that error, for a plain and for an encrypted spool, and for both readers: the one
 *   that indexes the body and the one that gives a family page by page.
 * - Every file that a read opened is closed afterwards: when its reader stops early, and when a body is read whole, one kind of record after the other.
 * - A whole spool of either form is read to its end.
 *
 * The error is put on the stream the server itself opened (`fs.createReadStream`), after its first bytes.
 *
 * No database. Run: node --test --test-timeout=30000 testing/standalone/an-export-spool-whose-disk-fails-is-refused.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from '../_shared/wait-for.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-spool-disk-'));
const originalOpen = fs.createReadStream;
/** More than one read of the file (256 KB each) for each kind of record, so an error after the first one comes in the middle. */
const RECORDS = 6_000;

let box; let exportStream; let opened = []; let failing = false;
before(async () => {
  box = await import('../../server/dist/config/secretbox.js');
  exportStream = await import('../../server/dist/sync/export-stream.js');
});
after(() => {
  delete process.env['YTHRIL_MASTER_KEY'];
  fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  opened = [];
  fs.createReadStream = function seen(...args) {
    const stream = originalOpen.apply(this, args);
    opened.push(stream);
    if (failing) stream.once('data', () => { stream.destroy(Object.assign(new Error('the disk gave nothing back'), { code: 'EIO' })); });
    return stream;
  };
});
afterEach(() => {
  fs.createReadStream = originalOpen;
  failing = false;
  for (const stream of opened) stream.destroy();
});

/** Every file stream the case opened is closed. */
const allClosed = () => waitFor(
  () => opened.every((stream) => stream.closed), 5_000, 10, () => `${opened.filter((stream) => !stream.closed).length} of ${opened.length} still open`,
  { what: 'every file the read opened to be closed' },
);

const body = Buffer.from(JSON.stringify({
  exportedAt: '2026-11-01T00:00:00.000Z', spaceId: 's',
  facts: Array.from({ length: RECORDS }, (_, i) => ({ _id: `f${i}`, spaceId: 's', fact: `a fact of some length, number ${i}`, tags: [], seq: i + 1 })),
  entities: Array.from({ length: RECORDS }, (_, i) => ({ _id: `e${i}`, spaceId: 's', name: `an entity of some length, number ${i}`, type: 'thing', tags: [], seq: i + 1 })),
}));

for (const encrypted of [false, true]) {
  const form = encrypted ? 'an encrypted spool' : 'a plain spool';
  const spool = () => {
    const abs = path.join(root, `${encrypted ? 'locked' : 'plain'}.spool`);
    if (!encrypted) { fs.writeFileSync(abs, body); return abs; }
    const key = crypto.randomBytes(32);
    process.env['YTHRIL_MASTER_KEY'] = key.toString('base64');
    fs.writeFileSync(abs, box.encryptChunked(body, box.deriveKey({ kind: 'key', key })));
    return abs;
  };

  describe(form, () => {
    it('whose disk fails in the middle rejects the read with that error, and leaves no file open', async () => {
      const abs = spool();
      failing = true;
      await assert.rejects(exportStream.indexExportBody(abs), { code: 'EIO' });
      assert.ok(opened.length > 0, 'the control: the read opened no file');
      await allClosed();
    });

    it('whose disk fails while a family is read page by page rejects with that error, and leaves no file open', async () => {
      const abs = spool();
      const index = await exportStream.indexExportBody(abs);
      opened = []; failing = true;
      await assert.rejects(async () => { for await (const page of exportStream.readFamilyPages(abs, index, 'facts')) assert.ok(page.length > 0); }, { code: 'EIO' });
      assert.ok(opened.length > 0, 'the control: the read opened no file');
      await allClosed();
    });

    it('whose reader stops after the first page leaves no file open', async () => {
      const abs = spool();
      const index = await exportStream.indexExportBody(abs);
      opened = [];
      for await (const page of exportStream.readFamilyPages(abs, index, 'facts')) { assert.equal(page[0]._id, 'f0'); break; }
      assert.ok(opened.length > 0, 'the control: the read opened no file');
      await allClosed();
    });

    it('that is read whole, one kind of record after the other, leaves no file open', async () => {
      const abs = spool();
      const index = await exportStream.indexExportBody(abs);
      opened = [];
      for (const family of ['facts', 'entities']) {
        let read = 0;
        for await (const page of exportStream.readFamilyPages(abs, index, family)) read += page.length;
        assert.equal(read, RECORDS, family);
      }
      assert.ok(opened.length > 1, 'the control: the two kinds were read from one stream');
      await allClosed();
    });

    it('that is whole is indexed to its end', async () => {
      const index = await exportStream.indexExportBody(spool());
      assert.equal(index.families.get('facts')?.count, RECORDS);
      assert.equal(index.families.get('entities')?.count, RECORDS);
    });
  });
}
