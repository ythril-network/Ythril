/**
 * A deletion made here also refuses the earlier versions of the file that a member may still hold.
 *
 * ## The rule (`alsoErases`, `files/tombstone-store.ts`; compared by `erasedBy`, `files/tombstone-shadow.ts`)
 *
 *  1. A deletion takes along the hashes of the versions that were sent to a member and never confirmed, and of the one last agreed with each member. A member
 *     that does not carry the deletion out and still lists such a version does not bring the file back: not by its list, and not by an upload. A version counts
 *     as sent before its first byte leaves, so it does not matter how far the member is with it.
 *  2. Any other bytes at the path are a new file, and so is an earlier version whose record is newer than the deletion.
 *  3. The hashes go with the deletion where it is written anew, are bounded, and never leave this instance. A deletion without them refuses what it erased.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-deletion-refuses-the-earlier-versions-a-member-may-hold-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { holdsWithin } from '../_shared/wait-for.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'erasedtoo';
const AGREED = 'the version both hold', SENT = 'the edit that was sent', LAST = 'the last edit';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

describe('a deletion refuses the earlier versions a member may hold', { skip }, () => {
  let door, cascade, tombstones, memory;
  let files = 0;
  let file;
  const downloads = () => door.state.fileDownloads.filter(d => d.path === file).length;
  const deletionOf = () => door.coll(S, 'file_tombstones').findOne({ path: file });

  /** An edit made here, with its record, as an upload leaves both. */
  async function edit(text) {
    door.writeLocalFile(S, file, text);
    await door.coll(S, 'files').updateOne({ _id: file }, { $set: { sha256: sha256(text), author: { instanceId: door.instanceId, instanceLabel: 'here' } }, $inc: { seq: 1 } });
  }
  /** SENT is stored by the member, and its answer is lost. */
  async function sendAndLoseTheAnswer() {
    await edit(SENT);
    door.state.fileUpload = (info, res) => {
      if (info.path !== file) return false;
      door.seedPeerFile(S, file, SENT);
      res.status(200).type('text/html').send('<html>gateway</html>');
      return true;
    };
    await door.sync();
    door.state.fileUpload = null;
  }
  /** The member answers our deletions and carries none of them out. */
  const memberDeclines = () => {
    door.state.fileTombstonePost = (req, res) => { res.json({ applied: 0, refused: 0, declined: (req.body?.tombstones ?? []).length }); };
  };
  const remove = () => cascade.deleteFileCascade(S, file);

  /** The member keeps listing its version, and the file stays deleted here. */
  async function assertStaysDeleted() {
    const before = downloads();
    for (let i = 0; i < 2; i++) await door.sync();
    assert.ok(door.state.manifestRequests.length > 0, 'fixture: the member was not asked for its files');
    assert.ok(!door.localFileExists(S, file), 'the deleted file came back');
    assert.equal(downloads(), before, 'the erased bytes were fetched');
  }

  before(async () => {
    door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } });
    cascade = await import('../../server/dist/files/delete-cascade.js');
    tombstones = await import('../../server/dist/files/tombstones.js');
    memory = await import('../../server/dist/sync/sent-unconfirmed.js');
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'both' });
    file = `note-${++files}.txt`;
    door.seedPeerFile(S, file, AGREED);
    await door.sync();
    const row = await door.coll(S, 'files').findOne({ _id: file });
    assert.equal(row?.syncBase?.[PEER], sha256(AGREED), 'fixture: both sides never agreed on a version');
  });

  it('a version that was sent and not confirmed stays deleted when the member declines the deletion', async () => {
    await sendAndLoseTheAnswer();
    await edit(LAST);
    await remove();
    memberDeclines();
    await assertStaysDeleted();
  });

  it('the version both sides last held stays deleted when an edit was never sent and the member declines the deletion', async () => {
    await edit(LAST);
    await remove();
    memberDeclines();
    await assertStaysDeleted();
  });

  it('the member uploads such a version: it is refused as erased', async () => {
    await sendAndLoseTheAnswer();
    await edit(LAST);
    await remove();
    const refused = {};
    for (const text of [LAST, SENT, AGREED, 'other bytes']) refused[text] = await tombstones.bytesShadowed(S, file, () => sha256(text));
    assert.deepEqual(refused, { [LAST]: true, [SENT]: true, [AGREED]: true, 'other bytes': false });
  });

  it('the exchange of deletions fails in one cycle: no file moves in it, and the version stays deleted in the next', async () => {
    await sendAndLoseTheAnswer();
    await edit(LAST);
    await remove();
    door.state.fileTombstonePost = (_req, res) => { res.status(503).json({ error: 'scripted: try again' }); };
    await door.sync();
    assert.ok(!door.localFileExists(S, file) && downloads() === 1, 'a file moved past a deletion that was not taken');
    memberDeclines();
    await assertStaysDeleted();
  });

  it('other bytes at the path are a new file', async () => {
    await edit(LAST);
    await remove();
    memberDeclines();
    door.seedPeerFile(S, file, 'made anew there');
    await door.sync();
    assert.ok(door.localFileExists(S, file), 'a new file was taken for an earlier version of the deleted one');
  });

  it('an earlier version with a record newer than the deletion is a file made anew', async () => {
    await edit(LAST);
    await remove();
    memberDeclines();
    const { rowSeq } = await deletionOf();
    await door.seedPeerRecords(S, 'filemeta', [build.filemeta(S, file, rowSeq + 50, { author: PEER_AUTHOR, sha256: sha256(AGREED), sizeBytes: AGREED.length })]);
    door.state.family = door.serveFamily;
    await door.sync();
    assert.ok(door.localFileExists(S, file), 'an old version that was put back on purpose was refused');
  });

  it('the file is changed and deleted while the member still takes the version before: that version is refused too', async () => {
    await edit(SENT);
    let known;
    door.state.fileUpload = (info, res) => {
      if (info.path !== file) return false;
      void (async () => {
        door.seedPeerFile(S, file, SENT);
        known = await holdsWithin(() => memory.sentTo(PEER, S, file).includes(sha256(SENT)), 3_000, 10, { what: 'the version on its way to be known' });
        await edit(LAST);
        await remove();
      })().finally(() => { res.status(200).type('text/html').send('<html>gateway</html>'); });
      return true;
    };
    memberDeclines();
    await door.sync();
    door.state.fileUpload = null;
    assert.ok(known, 'the member holds the whole version, and nothing here knows that it was sent');
    assert.ok((await deletionOf()).alsoErases.includes(sha256(SENT)), 'the deletion does not name the version that was on its way');
    await assertStaysDeleted();
  });

  it('the file is changed and deleted when the version before is about to leave: that version is refused too', async () => {
    const { pushStoredFile } = await import('../../server/dist/sync/file-push.js');
    await edit(SENT);
    let known;
    await pushStoredFile({
      peerId: PEER, abs: path.join(door.localFilesRoot(S), file), size: SENT.length, sha256: sha256(SENT), onSent: h => memory.noteSent(PEER, S, file, h),
      send: async () => {
        known = memory.sentTo(PEER, S, file);
        await edit(LAST);
        await remove();
        return { status: 200, json: {} };
      },
    });
    assert.deepEqual(known, [sha256(SENT)], 'the version can leave before anything here knows that it was sent');
    assert.ok((await deletionOf()).alsoErases.includes(sha256(SENT)), 'the deletion does not name the version that was on its way');
  });

  it('a deletion whose note was dropped while its act still ran is published with them', async () => {
    await edit(LAST);
    const pending = await tombstones.writePendingFileTombstones(S, [file]);
    await door.coll(S, 'file_tombstones').deleteMany({ path: file });
    await tombstones.confirmFileTombstones(pending);
    assert.deepEqual((await deletionOf())?.alsoErases, [sha256(AGREED)]);
  });

  it('the hashes are bounded, the ones sent and not confirmed first, and never stand for the erased version itself', async () => {
    const { MAX_ALSO_ERASES } = await import('../../server/dist/files/tombstone-store.js');
    await edit(LAST);
    const bases = Object.fromEntries(Array.from({ length: MAX_ALSO_ERASES + 2 }, (_, i) => [`syncBase.member-${i}`, `agreed-${i}`]));
    await door.coll(S, 'files').updateOne({ _id: file }, { $set: bases });
    for (const h of ['sent-1', 'sent-2', sha256(LAST)]) memory.noteSent('another member', S, file, h);
    await remove();
    const { contentHash, alsoErases } = await deletionOf();
    assert.equal(contentHash, sha256(LAST));
    assert.equal(alsoErases.length, MAX_ALSO_ERASES);
    assert.deepEqual(alsoErases.slice(0, 2), ['sent-1', 'sent-2']);
    assert.ok(!alsoErases.includes(sha256(LAST)), 'the erased version is named twice');
  });

  it('they never leave this instance', async () => {
    await edit(LAST);
    await remove();
    await door.sync();
    const sent = door.state.fileTombstonesReceived.filter(t => t.path === file);
    assert.ok(sent.length > 0 && (await deletionOf()).alsoErases.length > 0, 'fixture: the deletion was not sent, or has no earlier version');
    assert.ok(sent.every(t => !('alsoErases' in t) && !('contentHash' in t)), 'the hashes were sent to the member');
  });

  it('a deletion without them refuses what it erased, and nothing else', async () => {
    await door.coll(S, 'file_tombstones').insertOne({
      _id: 'from-an-older-release', spaceId: S, path: 'older.txt', deletedAt: '2026-09-01T00:00:00.000Z', positionAt: '2026-09-01T00:00:00.000Z',
      issuer: door.instanceId, issuedHere: true, origin: 'own', rowSeq: 3, contentHash: sha256(LAST),
    });
    const answers = await Promise.all([LAST, AGREED].map(text => tombstones.bytesShadowed(S, 'older.txt', () => sha256(text))));
    assert.deepEqual(answers, [true, false]);
  });
});
