/**
 * Another member's deletion that lets the record of a file in lets its content in too; what was deleted here stays deleted.
 *
 * ## The rule
 *
 * A deletion that another member issued does not refuse the version of a file that its proven author delivers: the record lands. Its content lands as
 * well, by every door bytes arrive by, when the member that brings it delivered the record or is the record's author. An arriving record carries no hash
 * of the content, so the row alone cannot say which content it stands for; who brings it can.
 *
 * Everything else stays refused: bytes with no record, bytes over a placeholder that arriving bytes made, bytes of a member that neither delivered nor
 * wrote the record, and what was deleted on this instance, whoever sends it again, an entry that never had its content included. For that last one the
 * record can stand without its content, and the log names the path once. A deletion made here is about the file it was made for: a file whose record says
 * that it was made later has its content.
 *
 * A deletion that the file has passed is not sent to members any more, and the record is offered to them again with the content. A file that is uploaded
 * here, or moved here, at a path that another member had deleted has passed that deletion as well.
 *
 * Beside a new file at the path, the deleted content that a member brings is kept as a conflict copy, whoever made the deletion.
 *
 * The sender's half: "that file was deleted" is an answer about content whose record is there. Given before the record arrived it is not kept, and the
 * content is offered again. Kept, it ends after a day or a day and a half.
 *
 * ## What it prevents
 *
 * A record that stands for ever without its content, here or at a member that this instance passes files on to.
 *
 * Run: node --test testing/standalone/the-content-of-a-file-is-refused-only-with-its-record-db.test.js   (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR, LATERAL, peerSide } from './_pull-door.mjs';
import { openByteDoor, USER_TOKEN } from './_byte-door.mjs';
import { postWhole, postInHalves } from './_byte-door-uploads.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'contentrec';
const CONTENT = 'the content its author still holds';
const HELD_AT = '2026-09-01T00:00:05.000Z';
/** When a file was made: before the deletions of these cases, and after them. */
const EARLIER = '2026-08-01T00:00:00.000Z', LATER = '2026-10-01T00:00:00.000Z';
const HOUR = 3_600_000;
const THIRD = { instanceId: 'a-third-instance', instanceLabel: 'Third' };
const sha = (s) => createHash('sha256').update(s).digest('hex');

let door, bytes, tombs, memory, cascade;

const row = (p) => door.coll(S, 'files').findOne({ _id: p, deletedAt: { $exists: false } });
const deletion = (p, extra) => ({ _id: `held-${p}`, spaceId: S, path: p, deletedAt: HELD_AT, positionAt: HELD_AT, ...extra });
/** A deletion held here that erased `CONTENT` at `p`, at a version above every record of these cases. By another member unless a case says otherwise. */
const hold = (p, extra = {}) => door.coll(S, 'file_tombstones').insertOne(deletion(p, { rowSeq: 500, contentHash: sha(CONTENT), issuer: LATERAL, ...extra }));
/** A deletion made on this instance of an entry that had no content, so it names none. */
const deleteEntryHere = (p, extra = {}) =>
  door.coll(S, 'file_tombstones').insertOne(deletion(p, { _id: `own-${p}`, issuer: door.instanceId, issuedHere: true, ...extra }));
/** The record of the file at version 7, delivered by the fake peer through the push door, which is what proves its deliverer. */
const deliverRecord = (p, extra = {}) =>
  door.push('/batch-upsert', { filemeta: [build.filemeta(S, p, 7, { author: PEER_AUTHOR, sizeBytes: CONTENT.length, ...extra })] }, { spaceId: S, token: peerToken(PEER) });
/** A deletion of version 500 that another member sends, by itself unless a case says otherwise. */
const deliverDeletion = async (p, extra = {}) => {
  const tombstones = [{ _id: `sent-${p}`, spaceId: S, path: p, deletedAt: HELD_AT, issuer: LATERAL, rowSeq: 500, ...extra }];
  const answer = await door.push('/file-tombstones', { spaceId: S, tombstones }, { spaceId: S, token: peerToken(LATERAL) });
  assert.equal(answer.code, 200, JSON.stringify(answer.body));
  return door.coll(S, 'file_tombstones').findOne({ path: p });
};
/** The same record as another member passed it on. */
const recordFrom = (p, extra) => door.coll(S, 'files').insertOne(build.filemeta(S, p, 7, { author: PEER_AUTHOR, deliveredBy: PEER, sizeBytes: CONTENT.length, ...extra }));

/** An upload of `CONTENT` by the member `from`, in the shape `send` gives it. Answers whether it is stored here afterwards. */
const uploaded = (send, extra = {}) => async (p, from = PEER) => {
  await send(bytes, { space: S, path: p, content: CONTENT, token: peerToken(from), ...extra });
  return door.localFileExists(S, p);
};
/** The ways a member uploads. One in parts promises the hash of the whole file, as this release sends it, or does not, as an older one. */
const UPLOADS = {
  'an upload in one body': uploaded(postWhole),
  'an upload in parts': uploaded(postInHalves, { promised: sha(CONTENT) }),
  'an upload in parts without the hash of the file': uploaded(postInHalves),
};
/** Every way the content arrives. */
const DOORS = {
  'the manifest pull': async (p) => { door.seedPeerFile(S, p, CONTENT); await door.sync(); return door.localFileExists(S, p); },
  ...UPLOADS,
};
const atEvery = (doors, stored) => Object.fromEntries(Object.keys(doors).map(name => [name, stored]));

/** What stands at the path before the content comes: `version` of the live row, or none. A row that is not there would let a case pass for another reason. */
const assertStands = async (p, version) => assert.equal((await row(p))?.seq, version, `fixture: the record at ${p} is not the one of this case`);

describe('the content of a file whose path has a held deletion', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'contentrec', spaces: [S], files: true, lateral: true, type: 'closed', direction: 'both', meta: { [S]: { suppressEmbeddings: true } } });
    bytes = await openByteDoor();
    tombs = await import('../../server/dist/files/tombstones.js');
    memory = await import('../../server/dist/sync/told-tombstoned.js');
    cascade = { ...await import('../../server/dist/files/delete-cascade.js'), ...await import('../../server/dist/files/move-cascade.js') };
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset();
    memory.forgetToldTombstoned();
    memory.setUploadAnswerClockForTest(null);
    delete door.config().softDeleteFileMeta;
  });

  it('content that came before its record and was erased by another member\'s deletion is back, with the record, after the next cycle', async () => {
    const p = 'first-the-bytes.txt';
    const record = build.filemeta(S, p, 7, { author: PEER_AUTHOR, sizeBytes: CONTENT.length, sha256: sha(CONTENT) });
    door.seedPeerFile(S, p, CONTENT);
    await door.seedPeerRecords(S, 'filemeta', [record]);
    await door.sync();
    assert.equal(door.localFileExists(S, p), true, 'fixture: the content did not arrive ahead of its record');
    assert.equal((await deliverDeletion(p))?.contentHash, sha(CONTENT), 'fixture: the deletion did not erase the new content');
    door.state.records[S] = { filemeta: [{ ...record, pos: Date.now() * 1000 }] };
    await door.sync();
    assert.deepEqual({ version: (await row(p))?.seq, content: door.localFileExists(S, p) }, { version: 7, content: true });
  });

  /** What stands at the path when the content comes, and `version` of the record there. */
  const STORED = {
    'the member that brings it delivered the record as its own': { version: 7, set: async (p) => { await hold(p); await deliverRecord(p); } },
    'its author brings it, and another member had passed the record on': { version: 7, set: async (p) => { await hold(p); await recordFrom(p, { deliveredBy: LATERAL }); } },
    'the file that was deleted here had no record, and the one that comes is new': {
      version: 7, set: async (p) => { await deleteEntryHere(p); await deliverRecord(p, { createdAt: LATER }); },
    },
    'the file that was deleted here had no record, its deletion names the same content, and the one that comes is new': {
      version: 7, set: async (p) => { await deleteEntryHere(p, { contentHash: sha(CONTENT) }); await deliverRecord(p, { createdAt: LATER }); },
    },
    'the entry that was deleted here had a higher version than the new file': {
      version: 7, set: async (p) => { await deleteEntryHere(p, { rowSeq: 500 }); await deliverRecord(p, { createdAt: LATER }); },
    },
    'an entry was deleted here, and the record that stands there now names neither a version nor its content': {
      version: 0, set: async (p) => { await deleteEntryHere(p, { rowSeq: 500 }); await recordFrom(p, { seq: 0, createdAt: EARLIER }); },
    },
    'a member sent an old deletion of this instance back, and it had been of another file': {
      version: 7,
      set: async (p) => {
        const held = await deliverDeletion(p, { issuer: door.instanceId });
        assert.deepEqual([held?.issuer, held?.issuedHere, held?.contentHash], [door.instanceId, undefined, undefined], 'fixture: the deletion that came back is not held, or as one made here');
        await deliverRecord(p, { createdAt: EARLIER });
      },
    },
  };
  const REFUSED = {
    'no record stands at the path': { set: (p) => hold(p) },
    'only a placeholder that arriving bytes made stands there': {
      version: 0,
      set: async (p) => {
        await hold(p);
        await door.coll(S, 'files').insertOne(build.filemeta(S, p, 0, { author: PEER_AUTHOR, deliveredBy: PEER, sizeBytes: CONTENT.length }));
      },
    },
    'the record was written by a third member and only passed on': { version: 7, set: async (p) => { await hold(p); await recordFrom(p, { author: THIRD }); } },
    'the file was deleted on this instance': {
      version: 7, set: async (p) => { await hold(p, { issuer: door.instanceId, issuedHere: true }); await deliverRecord(p); },
    },
    'the file was deleted on this instance by a release that marked no deletion as its own': {
      version: 7, set: async (p) => { await hold(p, { issuer: door.instanceId }); await deliverRecord(p); },
    },
    'the entry was deleted on this instance while its content was missing, and the record came again': {
      version: 7, set: async (p) => { await hold(p); await deleteEntryHere(p, { rowSeq: 7 }); await deliverRecord(p, { createdAt: EARLIER }); },
    },
    'the entry was deleted on this instance while its content was missing, and only the content comes': {
      set: async (p) => {
        await deliverRecord(p);
        await cascade.deleteFileCascade(S, p);
        const { issuedHere, rowSeq, contentHash } = await door.coll(S, 'file_tombstones').findOne({ path: p }) ?? {};
        assert.deepEqual({ issuedHere, rowSeq, contentHash }, { issuedHere: true, rowSeq: 7, contentHash: undefined }, 'fixture: not the deletion of an entry without content');
      },
    },
    'the file that was deleted here had no record, its deletion names the content, and the record that comes is of an older file': {
      version: 7, set: async (p) => { await deleteEntryHere(p, { contentHash: sha(CONTENT) }); await deliverRecord(p, { createdAt: EARLIER }); },
    },
    'its author deleted it, which refuses the record as well': { set: async (p) => { await hold(p, { issuer: PEER }); await deliverRecord(p); } },
  };
  for (const [outcome, cases] of Object.entries({ stored: STORED, refused: REFUSED })) {
    for (const [when, { set, version }] of Object.entries(cases)) {
      it(`content is ${outcome} at every door when ${when}`, async () => {
        const stored = {};
        for (const [i, [name, arrives]] of Object.entries(DOORS).entries()) {
          const p = `${outcome}-${i}.txt`;
          await set(p);
          await assertStands(p, version);
          stored[name] = await arrives(p);
          if (stored[name]) assert.equal((await row(p))?.sha256, sha(CONTENT), `${name}: the record does not name the content that arrived`);
        }
        assert.deepEqual(stored, atEvery(DOORS, outcome === 'stored'));
      });
    }
  }

  it('content is refused when a member brings it that neither delivered the record nor wrote it', async () => {
    const stored = {};
    for (const [i, [name, arrives]] of Object.entries(UPLOADS).entries()) {
      const p = `another-delivers-${i}.txt`;
      await hold(p);
      await deliverRecord(p);
      await assertStands(p, 7);
      stored[name] = await arrives(p, LATERAL);
    }
    assert.deepEqual(stored, atEvery(UPLOADS, false));
  });

  /** Whether a member still lists the deleted file or somebody uploaded the same content there again is not known here, so nothing is refused on a guess. */
  for (const [whose, held] of Object.entries({ 'another member\'s deletion': () => ({}), 'a deletion made here': () => ({ issuer: door.instanceId, issuedHere: true }) })) {
    it(`deleted content that a member brings is kept as one copy beside a new file here, at every door, with ${whose}`, async () => {
      const next = 'a new file at the path', found = {}, expected = {};
      for (const [i, [name, arrives]] of Object.entries(DOORS).entries()) {
        const p = `beside-the-new-file-${i}.txt`;
        await hold(p, held());
        const made = await postWhole(bytes, { space: S, path: p, content: next, token: USER_TOKEN });
        assert.ok([201, 202].includes(made.code), JSON.stringify(made));
        await arrives(p);
        const copies = (await door.coll(S, 'conflicts').find({}).toArray()).filter(c => JSON.stringify(c).includes(p)).length;
        found[name] = { copies, sha256: (await row(p))?.sha256 };
        expected[name] = { copies: 1, sha256: sha(next) };
      }
      assert.deepEqual(found, expected);
    });
  }

  it('an upload in parts that was refused while it asked for room stays refused when its record lands before the end, and is stored when it is sent again', async () => {
    const p = 'the-record-lands-in-between.txt';
    const decidingRead = JSON.stringify({ _id: 1, ...(await import('../../server/dist/files/tombstone-shadow.js')).STORED_ROW_PROJECTION });
    const collection = Object.getPrototypeOf(door.mongo.col('probe')), { find } = collection;
    const space = door.config().spaces.find(s => s.id === S);
    let isArmed = false;
    /** Another member deletes the file between the two parts, and the record lands right after the first question about the last part has read the row. */
    const sender = { post: async (part) => { const answer = await bytes.post(part); if (!isArmed && answer.code === 202) { await hold(p); isArmed = true; } return answer; } };
    collection.find = function reading(...args) {
      const cursor = find.apply(this, args);
      if (!isArmed || this.collectionName !== `${S}_files` || JSON.stringify(args[1]?.projection) !== decidingRead) return cursor;
      collection.find = find;
      const read = cursor.toArray.bind(cursor);
      cursor.toArray = async () => { const rows = await read(); await recordFrom(p); return rows; };
      return cursor;
    };
    space.maxGiB = 1;   // the room of an upload is asked only where a limit is set
    try {
      const { last } = await postInHalves(sender, { space: S, path: p, content: CONTENT, token: peerToken(PEER), promised: sha(CONTENT) });
      await assertStands(p, 7);
      assert.deepEqual({ answer: last.body, stored: door.localFileExists(S, p) }, { answer: { tombstoned: true }, stored: false });
      assert.equal(await UPLOADS['an upload in parts'](p), true, 'sent again beside its record, the content is not stored');
    } finally {
      collection.find = find;
      delete space.maxGiB;
    }
  });

  it('a record whose content stays refused is named in the log, once in several cycles', async () => {
    const p = 'deleted-here-and-sent-again.txt';
    await hold(p, { issuer: door.instanceId, issuedHere: true });
    await deliverRecord(p);
    await assertStands(p, 7);
    door.seedPeerFile(S, p, CONTENT);
    const { lines } = await logLinesDuring(async () => { for (let i = 0; i < 3; i++) await door.sync(); });
    assert.equal(door.localFileExists(S, p), false, 'fixture: the content was stored');
    assert.equal(lines.filter(l => l.includes(p)).length, 1, `lines that name the path:\n${lines.filter(l => l.includes(p)).join('\n')}`);
  });

  describe('a deletion that the file has passed', () => {
    const served = async () => (await tombs.publishedFileTombstones(S)).map(t => t.path).sort();

    it('is sent to members while only the record stands, and no longer once the content is here', async () => {
      const p = 'passed.txt';
      await hold(p);
      await deliverRecord(p);
      assert.deepEqual(await served(), [p], 'fixture: the deletion is not sent before the content came');
      assert.equal(await DOORS['an upload in one body'](p), true, 'the content was not stored');
      assert.deepEqual(await served(), []);
    });

    it('leaves the page of a member as long as it was: the pages behind it are still read', async () => {
      for (const p of ['kept.txt', 'passed.txt']) await hold(p);
      await deliverRecord('passed.txt');
      assert.equal(await DOORS['an upload in one body']('passed.txt'), true, 'the content was not stored');
      const { rows, through, next } = await tombs.publishedFileTombstonePage(S, { at: '' });
      assert.deepEqual({ rows: rows.map(t => t.path), through: through.map(t => t.path).sort(), next }, { rows: ['kept.txt'], through: ['kept.txt', 'passed.txt'], next: null });
    });

    it('is followed by the record: it takes a new place in what members read once its content is here', async () => {
      const p = 'offered-again.txt';
      await hold(p);
      await deliverRecord(p);
      const before = (await row(p)).pos;
      assert.equal(await DOORS['an upload in one body'](p), true, 'the content was not stored');
      const { pos, seq } = await row(p);
      assert.ok(pos > before, `the place did not move: ${before}, then ${pos}`);
      assert.equal(seq, 7, 'arriving content gave the file a version of this instance');
    });

    it('is still sent when it was made here, also beside a member\'s record without content', async () => {
      const p = 'deleted-here.txt';
      await hold(p, { issuer: door.instanceId, issuedHere: true });
      await deliverRecord(p);
      await assertStands(p, 7);
      await DOORS['an upload in one body'](p);
      assert.deepEqual(await served(), [p]);
    });

    /** What a member gets that asks this instance for its deletions and its records of files, as a member that takes both from here does. */
    const given = async () => ({
      deletions: (await door.pull('/file-tombstones', { spaceId: S })).tombstones.map(t => t.path).sort(),
      records: (await door.pull('/filemeta', { spaceId: S })).items.map(f => f._id).sort(),
    });

    it('a member that asks gets the record and not the deletion, when both came from the member above this instance', async () => {
      const p = 'from-above.txt';
      await hold(p, { issuer: THIRD.instanceId, storedVia: PEER });
      await deliverRecord(p, { author: THIRD });
      assert.deepEqual(await given(), { deletions: [p], records: [p] }, 'fixture: the deletion is not sent before the content came');
      assert.equal(await DOORS['an upload in one body'](p), true, 'the content was not stored');
      assert.deepEqual(await given(), { deletions: [], records: [p] });
    });

    it('a member that asks gets the record and not the deletion, when a new file was uploaded here', async () => {
      const p = 'uploaded-here.txt';
      await deliverDeletion(p);
      const made = await postWhole(bytes, { space: S, path: p, content: CONTENT, token: USER_TOKEN });
      assert.ok([201, 202].includes(made.code), JSON.stringify(made));
      const { author, seq } = await row(p);
      assert.deepEqual([author.instanceId, seq > 500], [door.instanceId, true], 'fixture: not a file of this instance above the deleted version');
      assert.deepEqual(await given(), { deletions: [], records: [p] });
    });

    /** What stands today at an instance that was away while its parent took another member's file, with a lower version, at the path. */
    for (const [which, lateral] of Object.entries({ 'only takes files': false, 'passes files on': true })) {
      it(`after its time away an instance that ${which} has the new content beside the record with the higher version`, async () => {
        const p = `while-away-${lateral}.txt`, next = 'what the other member put there';
        const parentHolds = async (seq, author, content) => {
          const record = build.filemeta(S, p, seq, { author, sizeBytes: content.length, sha256: sha(content), pos: Date.now() * 1000 });
          await door.mongo.col(`${peerSide(S)}_files`).replaceOne({ _id: p }, { ...record, deliveredBy: author.instanceId }, { upsert: true });
          door.state.records[S] = { filemeta: [record] };
          door.seedPeerFile(S, p, content);
        };
        door.configure({ type: 'braintree', myParentInstanceId: PEER, direction: 'pull', lateral });
        await parentHolds(500, THIRD, CONTENT);
        await door.sync();
        await assertStands(p, 500);
        await door.seedPeerFileTombstones(S, [deletion(p, { issuer: THIRD.instanceId, rowSeq: 500, contentHash: sha(CONTENT) })]);
        await parentHolds(7, PEER_AUTHOR, next);
        for (let i = 0; i < 2; i++) await door.sync();
        const { seq, sha256 } = await row(p) ?? {};
        assert.deepEqual({ seq, sha256 }, { seq: 500, sha256: sha(next) });
      });
    }

    it('a member that asks gets the record and not the deletion, when a file was moved to the path here', async () => {
      const p = 'moved-here.txt', source = 'before-the-move.txt';
      await deliverDeletion(p);
      door.writeLocalFile(S, source, CONTENT);
      await recordFrom(source, { sha256: sha(CONTENT) });
      await cascade.moveFileCascade(S, source, p);
      assert.ok((await row(p))?.seq > 500, 'fixture: the file did not move above the deleted version');
      assert.deepEqual(await given(), { deletions: [source], records: [p] });
    });
  });

  describe('a member answers the sender that the content was deleted', () => {
    const uploadsOf = (p) => door.state.fileUploads.filter(u => u.path === p);
    /** Files made here. The fake peer answers the first upload of each as a deleted file's, and stores every later one, so that its next list shows it. */
    const makeFiles = async (files) => {
      door.configure({ direction: 'push' });
      for (const [p, content] of Object.entries(files)) {
        const made = await postWhole(bytes, { space: S, path: p, content, token: USER_TOKEN });
        assert.ok([201, 202].includes(made.code), JSON.stringify(made));
      }
      door.state.fileUpload = ({ path: p }, res) => {
        if (uploadsOf(p).length > 1) { door.seedPeerFile(S, p, files[p]); return false; }
        res.status(200).json({ tombstoned: true });
        return true;
      };
    };
    const offerTwice = async (p, { recordFails }) => {
      await makeFiles({ [p]: CONTENT });
      if (recordFails) door.state.failBatchAt = [1];
      const recordThere = () => door.state.batchRequests.some(r => r.status === 200 && r.ids.includes(p));
      await door.sync();
      const first = { record: recordThere(), uploads: door.state.fileUploads.length };
      await door.sync();
      return { first, second: { record: recordThere(), uploads: door.state.fileUploads.length } };
    };
    /** A cycle `hours` after `start`, by the clock the kept answers are read with. */
    const cycleAt = async (start, hours) => { memory.setUploadAnswerClockForTest(() => start + hours * HOUR); await door.sync(); };

    it('before it had the record: the content is offered again in the next cycle', async () => {
      const { first, second } = await offerTwice('told-too-early.txt', { recordFails: true });
      assert.deepEqual(first, { record: false, uploads: 1 }, 'fixture: the content was not offered ahead of its record');
      assert.deepEqual(second, { record: true, uploads: 2 }, 'the content is not offered again although its record is there now');
    });

    it('when it has the record: the same content is not offered again', async () => {
      const { first, second } = await offerTwice('told-in-time.txt', { recordFails: false });
      assert.deepEqual({ first, second }, { first: { record: true, uploads: 1 }, second: { record: true, uploads: 1 } });
    });

    it('when it has the record: the content is offered again a day and a half later, an empty file too', async () => {
      const files = { 'full.txt': CONTENT, 'empty.txt': '' };
      await makeFiles(files);
      const start = Date.now();
      const counts = () => Object.fromEntries(Object.keys(files).map(p => [p, uploadsOf(p).length]));
      await cycleAt(start, 0);
      await cycleAt(start, 23);
      assert.deepEqual(counts(), { 'full.txt': 1, 'empty.txt': 1 }, 'fixture: the answer was not kept for a day');
      await cycleAt(start, 37);
      assert.deepEqual(counts(), { 'full.txt': 2, 'empty.txt': 2 });
      assert.ok(await door.coll(S, 'files').findOne({ _id: 'empty.txt', [`syncBase.${PEER}`]: sha('') }), 'the empty file was offered, and what the member answered was not taken for a delivery');
    });

    /** The first offer of a file is answered with `status` and `json`; then a person edits its description, which sends the record again. */
    const uploadsAfterAnEdit = async (p, status, json) => {
      await makeFiles({ [p]: CONTENT });
      door.state.fileUpload = (_req, res) => { if (uploadsOf(p).length > 1) return false; res.status(status).json(json); return true; };
      await door.sync();
      await door.sync();
      assert.equal(uploadsOf(p).length, 1, 'fixture: the answer was not kept');
      const { updateFileMeta } = await import('../../server/dist/files/file-meta.js');
      await updateFileMeta(S, p, { description: 'said in other words' });
      await door.sync();
      return uploadsOf(p).length;
    };

    it('when it has the record: the content is offered again as soon as the record is sent again', async () => {
      assert.equal(await uploadsAfterAnEdit('edited.txt', 200, { tombstoned: true }), 2);
    });

    it('a refusal of the content itself is not ended by an edit of the description', async () => {
      assert.equal(await uploadsAfterAnEdit('refused.txt', 400, { error: 'refused' }), 1);
    });

    it('answers that end together are asked again over several cycles, at most 100 files in one', async () => {
      const names = Array.from({ length: 110 }, (_, i) => `many-${i}.txt`);
      await makeFiles(Object.fromEntries(names.map(p => [p, `content of ${p}`])));
      const start = Date.now();
      await cycleAt(start, 0);
      assert.equal(door.state.fileUploads.length, names.length, 'fixture: not every file was offered');
      const perCycle = [];
      for (let i = 0; i < 3; i++) {
        const sent = door.state.fileUploads.length;
        await cycleAt(start, 48);
        perCycle.push(door.state.fileUploads.length - sent);
      }
      assert.deepEqual(perCycle, [100, 10, 0]);
    });
  });

  describe('with softDeleteFileMeta, a file that was deleted here and is made again by a member', () => {
    /** A member's file with its record, deleted here by a person, whose row stays as a record of it; then the member's next version. */
    const madeAgain = async (p, content) => {
      door.config().softDeleteFileMeta = true;
      const record = build.filemeta(S, p, 7, { author: PEER_AUTHOR, sizeBytes: CONTENT.length, sha256: sha(CONTENT) });
      door.seedPeerFile(S, p, CONTENT);
      door.state.records[S] = { filemeta: [{ ...record, pos: Date.now() * 1000 }] };
      await door.sync();
      await assertStands(p, 7);
      assert.equal(door.localFileExists(S, p), true, 'fixture: the member\'s file is not here');
      door.state.records[S] = { filemeta: [] };
      await cascade.deleteFileCascade(S, p);
      assert.ok((await door.coll(S, 'files').findOne({ _id: p }))?.deletedAt, 'fixture: the deletion left no record of the file');
      await door.sync();   // the member is told of the deletion before it makes the file again
      door.seedPeerFile(S, p, content);
      door.state.records[S] = { filemeta: [{ ...record, seq: 900, sizeBytes: content.length, sha256: sha(content), createdAt: LATER, pos: Date.now() * 1000 }] };
      await door.sync();
      await door.sync();
      return { live: await row(p) !== null, content: door.localFileExists(S, p) };
    };
    it('is here again when its content is another one', async () => {
      assert.deepEqual(await madeAgain('other-content.txt', 'a new content of the same path'), { live: true, content: true });
    });
    it('stays deleted when its content is the same: record and content alike', async () => {
      assert.deepEqual(await madeAgain('same-content.txt', CONTENT), { live: false, content: false });
    });
  });
});
