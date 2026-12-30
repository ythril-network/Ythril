/**
 * A version that was sent to a member is known again when the member lists it, also when the member's answer was lost.
 *
 * ## The rule (`sync/sent-unconfirmed.ts`, asked by `agreedVersions` in `sync/file-agreement.ts`)
 *
 *  1. The member lists a version that was sent to it and never confirmed: that version is the agreed one, so an edit made here since then follows it. No
 *     conflict copy is made here, and a member that is only sent files gets the edit as well.
 *  2. The listed version counts before its first byte leaves. Where the file changed between the list and the upload, the version of the bytes that left counts
 *     too, from the moment the last byte of the listed size is read: a member can answer at once, and what stands behind that size does not go.
 *  3. The member lists any other version: a conflict, as ever.
 *  4. The memory has limits, and past them, after a restart, after a wipe and in another space of the same name, a lost answer ends in a conflict copy.
 *
 * Every case has a file of its own, because the memory lasts as long as the process.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-version-that-was-sent-and-not-confirmed-is-known-again-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'sentonce', GOES = 'goesaway', FROM = 'renamedfrom', TO = 'renamedto';
const AGREED = 'the version both hold';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

describe('a version that was sent and not confirmed is known again', { skip }, () => {
  let door;
  let files = 0;
  const newFile = () => `note-${++files}.txt`;
  const write = (file, text) => door.writeLocalFile(S, file, text);
  const here = (file) => fs.readFileSync(path.join(door.localFilesRoot(S), file), 'utf8');
  const there = (file) => fs.readFileSync(path.join(door.peerFilesRoot(S), file), 'utf8');
  const sent = (file) => door.state.fileUploads.filter(u => u.path === file).map(u => u.sha256);
  const agreedOf = async (file) => (await door.coll(S, 'files').findOne({ _id: file }))?.syncBase?.[PEER];

  /** What the member does with an upload of `file`: `act(bytes, res)`; one that gives nothing back is answered as the real door answers a stored file. */
  const memberDoes = (file, act) => {
    door.state.fileUpload = (info, res) => info.path === file && act(res.req.body, res) === 'answered';
  };
  const stores = (file) => memberDoes(file, bytes => { door.seedPeerFile(S, file, bytes); });
  const LOST = {
    'an answer that nobody can read': (res) => { res.status(200).type('text/html').send('<html>gateway</html>'); },
    'a connection that breaks off before the answer': (res) => { res.destroy(); },
  };
  const storesAndTheAnswerIsLost = (file, lose = Object.values(LOST)[0]) =>
    memberDoes(file, (bytes, res) => { door.seedPeerFile(S, file, bytes); lose(res); return 'answered'; });
  const losesTheAnswer = (file) => memberDoes(file, (_bytes, res) => { Object.values(LOST)[0](res); return 'answered'; });

  /** Both sides hold AGREED, and this side knows it. */
  async function agreeOn(file) {
    door.seedPeerFile(S, file, AGREED);
    await door.sync();
    assert.equal(await agreedOf(file), sha256(AGREED), 'fixture: both sides never agreed on a version');
  }

  /** The edit reached the member, and nothing was kept beside the file. */
  async function assertFollowed(file, text) {
    assert.equal(there(file), text, 'the edit did not reach the member');
    assert.equal(here(file), text);
    assert.equal(await agreedOf(file), sha256(text), 'the edit was not agreed on');
    assert.equal(await door.coll(S, 'conflicts').countDocuments({}), 0, 'a conflict was recorded');
    const stem = file.slice(0, -'.txt'.length);
    assert.deepEqual(fs.readdirSync(door.localFilesRoot(S)).filter(n => n.startsWith(`${stem}_`)), [], 'a copy was kept beside the file');
  }

  before(async () => {
    door = await openPullDoor({ suite: S, spaces: [S], extraSpaces: [GOES, FROM], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } });
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset({ direction: 'both' }); });

  for (const direction of ['both', 'push']) {
    for (const [what, lose] of Object.entries(LOST)) {
      it(`${what}, exchange '${direction}': the next edit follows`, async () => {
        const file = newFile();
        await agreeOn(file);
        door.configure({ direction });
        write(file, 'the first edit');
        storesAndTheAnswerIsLost(file, lose);
        await door.sync();
        assert.equal(there(file), 'the first edit', 'fixture: the member did not store the first edit');
        assert.equal(await agreedOf(file), sha256(AGREED), 'fixture: the answer was read after all');

        write(file, 'the second edit');
        stores(file);
        await door.sync();
        await assertFollowed(file, 'the second edit');
      });
    }
  }

  it('a file that is new to the member: the next edit follows', async () => {
    const file = newFile();
    write(file, 'the first version');
    await door.coll(S, 'files').insertOne(build.filemeta(S, file, 1));   // its record, as an upload here leaves it
    storesAndTheAnswerIsLost(file);
    await door.sync();
    write(file, 'the second version');
    stores(file);
    await door.sync();
    await assertFollowed(file, 'the second version');
  });

  it('a file that is sent in parts: the next edit follows', async () => {
    const file = newFile();
    const first = 'a large first version '.repeat(8_000), second = 'a large second version '.repeat(8_000);
    await agreeOn(file);
    write(file, first);
    /** Takes parts as the real door does, and handles the whole file with `whole(text, res)`. */
    const takesParts = (whole) => {
      let parts = [];
      memberDoes(file, (bytes, res) => {
        const [, start, end, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.req.headers['content-range']).map(Number);
        if (start === 0) parts = [];
        parts.push(bytes);
        if (end + 1 < total) { res.status(202).json({ path: file, received: end + 1 }); return 'answered'; }
        return whole(Buffer.concat(parts), res);
      });
    };
    takesParts((bytes, res) => { door.seedPeerFile(S, file, bytes); LOST['an answer that nobody can read'](res); return 'answered'; });
    await door.sync();
    assert.equal(there(file), first, 'fixture: the member did not put the first edit together');
    assert.ok(sent(file).length > 1, 'fixture: the file went as one body');

    write(file, second);
    takesParts((bytes, res) => { door.seedPeerFile(S, file, bytes); res.status(201).json({ path: file, sha256: sha256(bytes) }); return 'answered'; });
    await door.sync();
    await assertFollowed(file, second);
  });

  it('the file changes between the list and the upload: the version that left is known, and the next edit follows', async () => {
    const earlier = `a-${newFile()}`, file = newFile();
    await agreeOn(file);
    write(file, 'as it was listed');
    write(earlier, 'sent before it');
    door.state.fileUpload = (info) => {
      if (info.path === earlier) write(file, 'as it went out..');   // of the same length: the size of the request is the listed one
      else if (info.path === file) door.seedPeerFile(S, file, 'as it went out..');
      return false;
    };
    await door.sync();
    assert.deepEqual(sent(file), [sha256('as it went out..')], 'fixture: the file did not change between its list and its upload');

    write(file, 'the next edit');
    stores(file);
    await door.sync();
    await assertFollowed(file, 'the next edit');
  });

  it('the member answers as soon as it has the last byte, before the file is read to its end: the version that left is known', async () => {
    const { pushStoredFile, PROBE_BYTES } = await import('../../server/dist/sync/file-push.js');
    const file = newFile(), left = 'v'.repeat(PROBE_BYTES), told = [];
    write(file, `${left} and what was written behind it since the list`);
    let answered = false;
    await pushStoredFile({
      peerId: 'a member whose limit is not known', abs: path.join(door.localFilesRoot(S), file), size: left.length, sha256: sha256('as it was listed'), onSent: h => told.push(h),
      send: async ({ body }) => {
        const reader = body.getReader();
        for (let taken = 0; taken < left.length;) taken += (await reader.read()).value.length;
        answered = true;
        return { status: 200, json: {} };
      },
    });
    assert.ok(answered, 'fixture: the member did not get the whole version');
    assert.deepEqual(told, [sha256('as it was listed'), sha256(left)], 'the version the member may hold is not known, or another one is');
  });

  it('two answers in a row are lost, and the member lists the older version: the next edit follows', async () => {
    const file = newFile();
    await agreeOn(file);
    losesTheAnswer(file);   // and it has stored neither by the time of the next list
    write(file, 'the first edit');
    await door.sync();
    write(file, 'the second edit');
    await door.sync();
    assert.deepEqual(sent(file), [sha256('the first edit'), sha256('the second edit')], 'fixture: the two edits did not go out');

    door.seedPeerFile(S, file, 'the first edit');
    write(file, 'the third edit');
    stores(file);
    await door.sync();
    await assertFollowed(file, 'the third edit');
  });

  it('the member lists a version of its own after a lost answer: both are kept, as in any conflict', async () => {
    const file = newFile();
    await agreeOn(file);
    write(file, 'our edit');
    storesAndTheAnswerIsLost(file);
    await door.sync();
    door.seedPeerFile(S, file, 'an edit made there');
    write(file, 'our next edit');
    stores(file);
    await door.sync();
    assert.deepEqual([here(file), there(file)], ['our next edit', 'an edit made there'], 'one side\'s edit was written over');
    assert.equal(await door.coll(S, 'conflicts').countDocuments({}), 1, 'no conflict was recorded');
  });

  describe('the limits of the memory', () => {
    let memory;
    before(async () => { memory = await import('../../server/dist/sync/sent-unconfirmed.js').catch(() => undefined); });
    const remembers = () => assert.ok(memory, 'this instance remembers nothing of what it sent');

    it('past them the oldest goes first, and one member does not push out another\'s', () => {
      remembers();
      const { MAX_SENT_PATHS, MAX_SENT_HASHES, noteSent, sentTo } = memory;
      noteSent('quiet', 'limits', 'a.txt', 'its own');
      for (let i = 0; i <= MAX_SENT_HASHES; i++) noteSent('busy', 'limits', 'a.txt', `hash ${i}`);
      assert.deepEqual(sentTo('busy', 'limits', 'a.txt'), Array.from({ length: MAX_SENT_HASHES }, (_, i) => `hash ${i + 1}`));
      for (let i = 0; i < MAX_SENT_PATHS; i++) noteSent('busy', 'limits', `b-${i}.txt`, 'hash');
      assert.deepEqual([sentTo('busy', 'limits', 'a.txt'), sentTo('busy', 'limits', 'b-0.txt'), sentTo('quiet', 'limits', 'a.txt')], [[], ['hash'], ['its own']]);
    });

    it('a hash that is sent again is the newest, and stands once', () => {
      remembers();
      for (const h of ['one', 'two', 'one']) memory.noteSent('m', 'again', 'a.txt', h);
      assert.deepEqual(memory.sentTo('m', 'again', 'a.txt'), ['two', 'one']);
    });

    it('nothing of a space counts after its files were wiped', async () => {
      remembers();
      const lifecycle = await import('../../server/dist/spaces/lifecycle.js');
      memory.noteSent(PEER, S, 'a.txt', 'hash');
      await lifecycle.wipeSpace(S, ['files']);
      assert.deepEqual([memory.sentTo(PEER, S, 'a.txt'), memory.sentAnythingTo(PEER, S)], [[], false]);
      memory.noteSent(PEER, S, 'a.txt', 'a later one');
      assert.deepEqual(memory.sentTo(PEER, S, 'a.txt'), ['a later one'], 'what is sent after the wipe is not remembered');
    });

    it('nothing is left under either id of a space that was renamed: the next space with the old one holds other files', async () => {
      remembers();
      const { renameSpace } = await import('../../server/dist/spaces/rename.js');
      for (const id of [FROM, TO]) memory.noteSent(PEER, id, 'a.txt', 'hash');
      await renameSpace(FROM, TO);
      assert.deepEqual([FROM, TO].map(id => memory.sentTo(PEER, id, 'a.txt')), [[], []]);
    });

    it('nothing of a deleted space is left for one that is made under its id later', async () => {
      remembers();
      const lifecycle = await import('../../server/dist/spaces/lifecycle.js');
      memory.noteSent(PEER, GOES, 'a.txt', 'hash');
      assert.equal(await lifecycle.removeSpace(GOES), true, 'fixture: the space was not deleted');
      assert.deepEqual(memory.sentTo(PEER, GOES, 'a.txt'), []);
    });
  });
});
