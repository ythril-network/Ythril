/**
 * Only the member's own answer that it stored these bytes is a delivery.
 *
 * Without such an answer our file stands, and it is offered to the member again. The case runs two cycles on purpose. Which answers count, over all
 * releases, is asserted in `a-peer-that-kept-its-own-copy-is-no-delivery.test.js`.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/an-upload-whose-answer-cannot-be-read-is-no-delivery-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openPullDoor } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'uploadanswer';
const FILE = 'note.txt';
const AGREED = 'the version both hold';
const OURS = 'our edit, which the member does not have yet';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

let door;

const here = () => fs.readFileSync(path.join(door.localFilesRoot(S), FILE), 'utf8');
const uploads = () => door.state.fileUploads.filter(u => u.path === FILE).length;

/** Answers that say nothing about the bytes, although their status is that of a stored file. */
const ANSWERS = {
  'a page of a gateway': (res) => { res.status(200).type('text/html').send('<html></html>'); },
  'JSON that does not say what became of the file': (res) => { res.json({ status: 'ok' }); },
  'an answer that breaks off': (res) => {
    res.writeHead(201, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"path":');
    setImmediate(() => res.destroy());
  },
};

describe('an upload whose answer cannot be read is no delivery', { skip }, () => {
  before(async () => { door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } }); });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'both' });
    // The first copy arrives through a sync, so it has a row and an agreed version. Bytes put on the disk alone have neither, and every case would pass.
    door.seedPeerFile(S, FILE, AGREED);
    await door.sync();
    const row = await door.coll(S, 'files').findOne({ _id: FILE });
    assert.deepEqual(Object.values(row?.syncBase ?? {}), [sha256(AGREED)], 'control: both sides never agreed on a version');
    door.writeLocalFile(S, FILE, OURS);
  });

  for (const [what, answer] of Object.entries(ANSWERS)) {
    it(`${what}: our edit stands after the next cycle, and is offered to the member again`, async () => {
      door.state.fileUpload = (info, res) => { if (info.path !== FILE) return false; answer(res); return true; };
      await door.sync();
      assert.equal(uploads(), 1, 'control: our edit was never sent');
      door.state.fileUpload = null;
      await door.sync();
      assert.equal(here(), OURS, 'the member\'s old version was laid over our edit, which it never received');
      assert.equal(uploads(), 2, 'the file was not offered again');
    });
  }

  it('a member that stored the file and answers without its hash is not sent it again: its file list shows that it has it', async () => {
    door.state.fileUpload = (info, res) => {
      if (info.path !== FILE) return false;
      door.seedPeerFile(S, FILE, OURS);
      res.json({ status: 'ok' });
      return true;
    };
    for (let cycle = 0; cycle < 3; cycle++) await door.sync();
    assert.equal(uploads(), 1, 'the whole file is sent again at every cycle');
    assert.equal(here(), OURS);
  });

  it('control: an upload answered by the member itself is a delivery, and is not sent again', async () => {
    door.state.fileUpload = (info, res) => {
      if (info.path !== FILE) return false;
      door.seedPeerFile(S, FILE, OURS);
      res.status(201).json({ path: FILE, sha256: info.sha256 });
      return true;
    };
    await door.sync();
    await door.sync();
    assert.equal(uploads(), 1);
    assert.equal(here(), OURS);
  });
});
