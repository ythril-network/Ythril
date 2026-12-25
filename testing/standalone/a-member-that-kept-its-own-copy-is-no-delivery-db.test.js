/**
 * An answer by which the member kept its own copy (`200 { conflict }`, `200 { skipped: 'older' }`) is no delivery (Q-1228).
 *
 * Our file stands, the member's version arrives beside it as a conflict copy, and the same bytes are not sent again. The case runs several cycles on
 * purpose.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-member-that-kept-its-own-copy-is-no-delivery-db.test.js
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

const S = 'keptcopy';
const FILE = 'note.txt';
const AGREED = 'the version both hold';
/** Another text in every case: a member that answered for these bytes once is not asked about them again. */
let ours;
let edits = 0;
const THEIRS = 'the edit the member made meanwhile';
const THEIRS_LATER = 'a second edit of the member';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

let door;

const here = () => fs.readFileSync(path.join(door.localFilesRoot(S), FILE), 'utf8');
const uploads = () => door.state.fileUploads.filter(u => u.path === FILE).length;
/** What lies beside the file here: the text of every conflict copy. */
const copies = () => fs.readdirSync(door.localFilesRoot(S)).filter(n => n !== FILE && n.startsWith('note_'))
  .map(n => fs.readFileSync(path.join(door.localFilesRoot(S), n), 'utf8'));

const ANSWERS = {
  'ours lies beside its own as a conflict copy': (info) => ({ path: FILE, sha256: info.sha256, conflict: { path: 'note_copy.txt' } }),
  'ours is the older version': (info) => ({ path: FILE, sha256: info.sha256, skipped: 'older' }),
};

describe('an upload the member answered by keeping its own copy is no delivery', { skip }, () => {
  before(async () => { door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } }); });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'both' });
    // The first copy arrives through a sync, so it has a row and an agreed version. Bytes put on the disk alone have neither, and every case would pass.
    door.seedPeerFile(S, FILE, AGREED);
    await door.sync();
    const row = await door.coll(S, 'files').findOne({ _id: FILE });
    assert.deepEqual(Object.values(row?.syncBase ?? {}), [sha256(AGREED)], 'control: both sides never agreed on a version');
    ours = `our edit of the file, ${++edits}`;
    door.writeLocalFile(S, FILE, ours);
  });

  for (const [what, answer] of Object.entries(ANSWERS)) {
    it(`"${what}": our file stands through the member's later versions, and is sent once`, async () => {
      door.state.fileUpload = (info, res) => {
        if (info.path !== FILE) return false;
        door.seedPeerFile(S, FILE, THEIRS);
        res.status(200).json(answer(info));
        return true;
      };
      await door.sync();
      assert.equal(uploads(), 1, 'control: our edit was never sent');
      await door.sync();
      assert.equal(here(), ours, 'the member\'s version was laid over our edit');
      assert.ok(copies().includes(THEIRS), 'the member\'s version did not arrive beside ours');

      door.seedPeerFile(S, FILE, THEIRS_LATER);
      await door.sync();
      assert.equal(here(), ours, 'the member\'s later version was laid over our edit');
      assert.ok(copies().includes(THEIRS_LATER), 'the member\'s later version did not arrive beside ours');
      assert.equal(uploads(), 1, 'the same bytes were sent again');
    });

    it(`"${what}": sent once, also while the member's file list goes on showing the version both held`, async () => {
      door.state.fileUpload = (info, res) => { if (info.path !== FILE) return false; res.status(200).json(answer(info)); return true; };
      for (let cycle = 0; cycle < 3; cycle++) await door.sync();
      assert.equal(uploads(), 1, 'the same bytes were sent again over the same copy');
      assert.equal(here(), ours);
    });

    it(`"${what}": a member that changed its copy and went back to the version both held is offered ours again`, async () => {
      door.state.fileUpload = (info, res) => { if (info.path !== FILE) return false; res.status(200).json(answer(info)); return true; };
      await door.sync();
      assert.equal(uploads(), 1, 'control: our edit was never sent');
      door.seedPeerFile(S, FILE, THEIRS);
      await door.sync();
      door.seedPeerFile(S, FILE, AGREED);
      door.state.fileUpload = null;
      await door.sync();
      assert.equal(uploads(), 2, 'our edit is not offered over the version both held');
      assert.equal(here(), ours);
    });

    it(`"${what}": a member that no longer has the file is offered ours again`, async () => {
      door.state.fileUpload = (info, res) => { if (info.path !== FILE) return false; res.status(200).json(answer(info)); return true; };
      await door.sync();
      assert.equal(uploads(), 1, 'control: our edit was never sent');
      door.state.fileUpload = null;
      fs.rmSync(path.join(door.peerFilesRoot(S), FILE));
      await door.sync();
      assert.equal(uploads(), 2, 'the member stays without the file');
      assert.equal(here(), ours);
    });
  }
});
