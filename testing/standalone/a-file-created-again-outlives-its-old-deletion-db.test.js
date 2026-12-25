/**
 * A file that was deleted and created again is not taken away by its OLD deletion, one that names no version.
 *
 * ## The defect
 *
 * A deletion stored by a release before 6.0.0 names no version, so nothing in it says that the file at its path is a new one. It was sent in every
 * exchange until every member had confirmed it. A member that had not had it before erased the new file, and one that passes deletions on kept the hash
 * of the erased bytes and refused the same bytes from then on: the record came back, the bytes never did.
 *
 * ## The rule (`createdAgainSince`, `files/tombstone-shadow.ts`), asked on both sides
 *
 *  1. **Such a deletion is not sent** while its file, created again since, stands here with its bytes; nor is a passed-on one. The page goes on past
 *     it, and a member's confirmation covers it. Once the file is deleted again, the deletions of the path go out.
 *  2. **A member does not apply it** to a file that its issuer created after it, whoever sends it.
 *  3. **A member that lost the bytes takes them again** once it has the record of the new file.
 *  4. Without proof the deletion counts as before. The proof itself is a table in `a-path-recreated-since-its-tombstone-is-one-question.test.js`.
 *
 * Run: node --test testing/standalone/a-file-created-again-outlives-its-old-deletion-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken, PEER_TOKEN } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { openByteDoor } from './_byte-door.mjs';
import { toolDoor } from './_file-act-doors.mjs';
import { pruneAt, sentThenAcknowledged } from './_position-hold.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'again';
const PAGE = 500;
const EARLIER = '2026-08-31T23:59:59.999Z';
const DELETED_AT = '2026-09-01T00:00:00.000Z';
const LATER = '2026-09-01T00:00:00.001Z';
const sha = (s) => createHash('sha256').update(s).digest('hex');

describe('a file created again outlives its old deletion', { skip }, () => {
  let door, bytes, self;
  const at = (i) => new Date(Date.UTC(2026, 9, 1, 0, 0, 0, i)).toISOString();
  const deletions = () => door.coll(S, 'file_tombstones');
  const old = (id, i, extra = {}) => ({ _id: id, spaceId: S, path: `${id}.txt`, deletedAt: DELETED_AT, positionAt: at(i), ...extra });
  /** A live file here: its bytes on disk (unless `bytes: false`) and its record. */
  async function file(id, { bytes: onDisk = true, author = self, createdAt = LATER, seq = 7, ...extra } = {}) {
    const text = `bytes of ${id}`;
    if (onDisk) door.writeLocalFile(S, `${id}.txt`, text);
    await door.coll(S, 'files').insertOne(build.filemeta(S, `${id}.txt`, seq, { author, createdAt, updatedAt: LATER, sizeBytes: text.length, sha256: sha(text), ...extra }));
  }
  const sentIn = (list) => [...new Set(list.map(t => t._id))].sort();
  const acked = () => door.member().lastFileTombstoneAckedAt?.[S];
  async function served() {
    const req = { method: 'GET', query: { spaceId: S }, params: {}, authToken: PEER_TOKEN, get: () => undefined, headers: {} };
    const res = { code: 200, body: undefined, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await door.handler('get', '/file-tombstones')(req, res);
    return sentIn(res.body.tombstones);
  }
  const deliver = (...tombstones) => door.push('/file-tombstones', { spaceId: S, tombstones }, { spaceId: S, token: peerToken(PEER) });

  before(async () => {
    door = await openPullDoor({ suite: 'createdagain', spaces: [S], files: true, meta: { [S]: { suppressEmbeddings: true } } });
    bytes = await openByteDoor();
    self = { instanceId: door.instanceId, instanceLabel: 'Receiver' };
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset(); });

  it('the sender leaves out exactly the deletions whose file is proven to be new, its own and a passed-on one, in the push and in the served page', async () => {
    door.configure({ direction: 'both' });
    await file('own');
    await file('passedon', { author: PEER_AUTHOR });
    await file('older', { createdAt: EARLIER });
    await file('other', { author: PEER_AUTHOR });
    await file('arrived', { seq: 0 });
    await file('nobytes', { bytes: false });
    await file('flagged', { deletedAt: LATER });
    await file('versioned');
    await deletions().insertMany([old('own', 0), old('passedon', 1, { issuer: PEER }), old('older', 2), old('other', 3), old('arrived', 4), old('nobytes', 5),
      old('flagged', 6), old('versioned', 7, { rowSeq: 3 }), old('gone', 8)]);
    const rest = ['arrived', 'flagged', 'gone', 'nobytes', 'older', 'other', 'versioned'];
    assert.deepEqual(await served(), rest, 'the served page');
    await door.sync();
    assert.deepEqual(sentIn(door.state.fileTombstonesReceived), rest, 'the push');
  });

  it('a file the disk gives no answer about proves nothing: its deletion is sent, and left out once the file can be seen', async () => {
    await file('unseen');
    await deletions().insertOne(old('unseen', 0));
    const real = fsp.lstat;
    let asked = 0;
    fsp.lstat = async (p, ...rest) => {
      if (!String(p).endsWith('unseen.txt')) return real.call(fsp, p, ...rest);
      asked++;
      throw Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' });
    };
    try { assert.deepEqual(await served(), ['unseen'], 'a failed look is taken for a file that is there'); } finally { fsp.lstat = real; }
    assert.ok(asked > 0, 'fixture: nothing looked at the file');
    assert.deepEqual(await served(), []);
  });

  it('a page of which nothing is sent does not stop the later ones, and the confirmation covers what was left out', async () => {
    door.configure({ direction: 'both' });
    const again = Array.from({ length: PAGE }, (_, i) => `again${i}`);
    for (const id of again) await file(id);
    await file('last');
    await deletions().insertMany([...again.map((id, i) => old(id, i)), old('gone', PAGE), old('last', PAGE + 1)]);
    await door.sync();
    assert.deepEqual(sentIn(door.state.fileTombstonesReceived), ['gone'], 'a deletion behind a page of left-out ones was not sent');
    assert.equal(acked(), at(PAGE + 1), 'the confirmation stops at a deletion that no member is ever sent');
  });

  it('a last page of which nothing is sent is confirmed too, also when it ends a run of deletions at one position', async () => {
    door.configure({ direction: 'both' });
    const gone = Array.from({ length: PAGE }, (_, i) => `a-gone${i}`);
    await file('b-again');
    await deletions().insertMany([...gone, 'b-again'].map(id => old(id, 0)));
    await door.sync();
    assert.equal(sentIn(door.state.fileTombstonesReceived).length, PAGE, 'fixture: the first page is not the full one');
    assert.equal(acked(), at(0), 'the page before it stays unconfirmed, and goes out again in every cycle');
  });

  it('a deletion the member refuses is not passed over: the confirmation stops at the left-out ones before its page, and it is sent again', async () => {
    door.configure({ direction: 'both' });
    const again = Array.from({ length: PAGE + 1 }, (_, i) => `again${i}`);
    for (const id of again) await file(id);
    await deletions().insertMany([...again.map((id, i) => old(id, i)), old('gone', PAGE + 1)]);
    door.state.fileTombstonePost = (_req, res) => { res.status(503).json({ error: 'not now' }); };
    for (const turn of [1, 2]) {
      await door.sync();
      assert.deepEqual(door.state.fileTombstonesReceived.map(t => t._id), Array(turn).fill('gone'), `cycle ${turn}`);
      assert.equal(acked(), at(PAGE - 1), `the confirmation went past a refused page in cycle ${turn}`);
    }
    door.state.fileTombstonePost = null;
    await door.sync();
    assert.equal(acked(), at(PAGE + 1), 'taken at last, and still not confirmed');
  });

  it('deleted again: that deletion is sent, with a version, and the old one is held back no longer', async () => {
    await file('twice');
    await deletions().insertOne(old('twice', 0));
    assert.deepEqual(await served(), [], 'fixture: the old deletion was sent');
    const { tool } = await toolDoor(S);
    assert.equal((await tool('delete_file', { path: 'twice.txt' })).code, 200);
    const later = (await deletions().find({ path: 'twice.txt', rowSeq: { $exists: true } }).toArray()).map(t => t._id);
    assert.equal(later.length, 1, 'fixture: the second deletion is not on record');
    assert.deepEqual(await served(), ['twice', later[0]].sort(), 'one of the two deletions of the path is not sent');
  });

  it('a member keeps a file its issuer created after the deletion, and loses one that is older, whoever sends it', async () => {
    await file('new', { author: PEER_AUTHOR });
    await file('older', { author: PEER_AUTHOR, createdAt: EARLIER });
    await file('arrived', { author: PEER_AUTHOR, seq: 0, deliveredBy: PEER });
    const wire = (id) => ({ _id: `old-${id}`, spaceId: S, path: `${id}.txt`, deletedAt: DELETED_AT });
    const answer = await deliver(wire('new'), wire('older'), wire('arrived'));
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    assert.deepEqual(['new', 'older', 'arrived'].map(id => door.localFileExists(S, `${id}.txt`)), [true, false, false]);
  });

  it('a member whose clock is behind applies a deletion made after the file, and passes on the time its issuer gave', async () => {
    door.configure({ lateral: true });
    const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
    const [created, deleted] = [inHours(1), inHours(2)];
    await file('ahead', { author: PEER_AUTHOR, createdAt: created });
    const answer = await deliver({ _id: 'old-ahead', spaceId: S, path: 'ahead.txt', deletedAt: deleted });
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    assert.ok(!door.localFileExists(S, 'ahead.txt'), 'the lowered time of the deletion made the deleted file look new');
    // The deleted file comes back from a member that has not had the deletion: it still has to be passed on. The removal left a marker at the path.
    await door.coll(S, 'files').deleteOne({ _id: 'ahead.txt' });
    await file('ahead', { author: PEER_AUTHOR, createdAt: created });
    assert.deepEqual(await served(), ['old-ahead'], 'the deletion is held back for the file it deleted');
  });

  it('a deletion dated ten years ahead is applied, and goes like any other once it is confirmed: its place is when it was received', async () => {
    door.configure({ lateral: true });
    await file('far', { author: PEER_AUTHOR });
    await deliver({ _id: 'old-far', spaceId: S, path: 'far.txt', deletedAt: new Date(Date.now() + 3650 * 86_400_000).toISOString() });
    assert.ok(!door.localFileExists(S, 'far.txt'), 'the deletion was not applied');
    const { sent, upTo } = await sentThenAcknowledged(S);
    assert.deepEqual(sent, ['far.txt'], 'it is not passed on');
    assert.ok(upTo <= new Date(Date.now() + 60_000).toISOString(), `its place is the sender's date: ${upTo}`);
    assert.equal(await pruneAt(S, upTo), 1, 'it stays for good');
  });

  it('an answer without a cursor is filled up past the ones left out, so that it looks complete only when it is', async () => {
    for (const id of ['new0', 'new1', 'new2']) await file(id);
    await deletions().insertMany(['new0', 'new1', 'gone0', 'new2', 'gone1', 'gone2'].map((id, i) => old(id, i)));
    const { publishedFileTombstones } = await import('../../server/dist/files/tombstones.js');
    const read = async (limit) => (await publishedFileTombstones(S, { limit })).map(t => t._id);
    assert.deepEqual(await read(2), ['gone0', 'gone1']);
    assert.deepEqual(await read(6), ['gone0', 'gone1', 'gone2']);
  });

  it('the same behind an instance in the middle, which passes on the deletion of the one that wrote the file', async () => {
    const FIRST = { instanceId: 'the-first-instance', instanceLabel: 'First' };
    await file('new', { author: FIRST, deliveredBy: PEER });
    await file('older', { author: FIRST, deliveredBy: PEER, createdAt: EARLIER });
    const wire = (id) => ({ _id: `old-${id}`, spaceId: S, path: `${id}.txt`, deletedAt: DELETED_AT, issuer: FIRST.instanceId });
    const answer = await deliver(wire('new'), wire('older'));
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    assert.deepEqual(['new', 'older'].map(id => door.localFileExists(S, `${id}.txt`)), [true, false]);
  });

  it('a member that lost the bytes takes them again once it has the record of the new file, and not before', async () => {
    const TEXT = 'the same bytes as before';
    const upload = () => bytes.post({ space: S, path: 'lost.txt', bytes: Buffer.from(TEXT), token: peerToken(PEER) });
    await deletions().insertOne(old('lost', 0, { issuer: PEER, contentHash: sha(TEXT), origin: 'relayed' }));
    assert.deepEqual((await upload()).body, { tombstoned: true }, 'the erased bytes came back without a record of a new file');
    const meta = build.filemeta(S, 'lost.txt', 9, { author: PEER_AUTHOR, createdAt: LATER, updatedAt: LATER });
    const answer = await door.push('/batch-upsert', { filemeta: [meta] }, { spaceId: S, token: peerToken(PEER) });
    assert.equal(answer.body.filemeta?.upserted, 1, `fixture: the record was not stored: ${JSON.stringify(answer.body)}`);
    const back = await upload();
    assert.ok([201, 202].includes(back.code) && door.localFileExists(S, 'lost.txt'), `the bytes of the new file are refused: ${JSON.stringify(back)}`);
  });
});
