/**
 * What a member answered to an upload counts for that offer only: our bytes over the copy the member lists, or over none.
 *
 * ## The rule (`offerOf`, `sync/told-tombstoned.ts`)
 *
 *  1. The same offer is not made twice: bytes that the member answered as a deleted file's, refused, or kept beside its own copy are not sent again
 *     while neither side changed.
 *  2. Any other offer is made: other bytes of ours, another copy at the member, or no copy there any more. So a member that lost the file it had kept
 *     gets ours, and a file that goes back to bytes the member once deleted is sent again after another version lay there.
 *
 * Every case runs several cycles on purpose: the answer is remembered between them.
 *
 * Run: node --test testing/standalone/an-answer-to-an-upload-counts-for-that-offer-only-db.test.js   (requires a prior build of server/)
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

const S = 'oneoffer';
const FILE = 'note.txt';
const AGREED = 'the version both hold';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

describe('an answer to an upload counts for that offer only', { skip }, () => {
  let door;
  let edits = 0;
  /** Another text in every case: the answers are remembered for as long as the process runs. */
  const newEdit = (what) => `${what}, ${++edits}`;
  const write = (text) => door.writeLocalFile(S, FILE, text);
  const here = () => fs.readFileSync(path.join(door.localFilesRoot(S), FILE), 'utf8');
  const sent = (text) => door.state.fileUploads.filter(u => u.path === FILE && u.sha256 === sha256(text)).length;
  const cycles = async (n) => { for (let i = 0; i < n; i++) await door.sync(); };
  /** The member answers every upload of the file with `answer(info)`: `{ status, body }`. */
  const answersWith = (answer) => {
    door.state.fileUpload = (info, res) => {
      if (info.path !== FILE) return false;
      const { status, body } = answer(info);
      res.status(status).json(body);
      return true;
    };
  };
  /** The member stores what it gets, as the real door does, so its next list shows it. */
  const stores = (...texts) => {
    door.state.fileUpload = (info) => {
      const text = texts.find(t => sha256(t) === info.sha256);
      if (info.path === FILE && text !== undefined) door.seedPeerFile(S, FILE, text);
      return false;
    };
  };

  before(async () => { door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } }); });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'both' });
    // The first version arrives through a sync, so it has a record and an agreed version.
    door.seedPeerFile(S, FILE, AGREED);
    await door.sync();
    const row = await door.coll(S, 'files').findOne({ _id: FILE });
    assert.deepEqual(Object.values(row?.syncBase ?? {}), [sha256(AGREED)], 'fixture: both sides never agreed on a version');
  });

  const KEPT_ITS_OWN = {
    'it kept its own copy and put ours beside it': (info) => ({ status: 200, body: { path: FILE, sha256: info.sha256, conflict: { path: 'note_copy.txt' } } }),
    'it kept its own copy, as ours is the older one': (info) => ({ status: 200, body: { path: FILE, sha256: info.sha256, skipped: 'older' } }),
    'it refuses these bytes': () => ({ status: 400, body: { error: 'these bytes are not taken' } }),
  };
  for (const [what, answer] of Object.entries(KEPT_ITS_OWN)) {
    it(`${what}: ours is sent once while the member lists the same copy, and again when it has none`, async () => {
      const ours = newEdit('our edit');
      write(ours);
      answersWith(answer);
      await cycles(3);
      assert.equal(sent(ours), 1, 'the same bytes were sent again over the same copy');

      fs.rmSync(path.join(door.peerFilesRoot(S), FILE));
      await cycles(1);
      assert.equal(sent(ours), 2, 'the member has no copy of the file, and ours was not offered to it');
      await cycles(2);
      assert.equal(sent(ours), 2, 'the second offer was made again after the same answer');
      assert.equal(here(), ours);
    });
  }

  it('a member that deleted these bytes is sent them once, and again after another version lay there', async () => {
    const deleted = newEdit('the version the member deleted');
    const between = newEdit('the version after it');
    fs.rmSync(path.join(door.peerFilesRoot(S), FILE));
    write(deleted);
    answersWith(() => ({ status: 200, body: { tombstoned: true } }));
    await cycles(3);
    assert.equal(sent(deleted), 1, 'the bytes the member deleted were sent again');

    write(between);
    stores(between, deleted);
    await cycles(1);
    assert.equal(sent(between), 1, 'control: the version after it was not sent');

    write(deleted);
    await cycles(2);
    assert.equal(sent(deleted), 2, 'the file went back to the older bytes, and the member keeps the version in between');
    assert.equal(fs.readFileSync(path.join(door.peerFilesRoot(S), FILE), 'utf8'), deleted);
    assert.equal(here(), deleted);
  });
});
