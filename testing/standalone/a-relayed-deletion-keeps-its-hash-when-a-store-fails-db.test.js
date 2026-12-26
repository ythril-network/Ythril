/**
 * An instance that passes a member's deletion on knows what it erased, also when the database failed between the two (bundle-507, Q-1226).
 *
 * ## The defect
 *
 * A deletion a member delivered was put on record AFTER the file was removed, with the hash of the row it erased: the hash is what refuses
 * the same bytes when another member still offers them. When the write of the record failed, the file was gone and nothing said so. The old
 * bytes were accepted at once, and the page, sent again, found no row to read the hash from: the record was stored without it, and the old
 * bytes were accepted for good.
 *
 * ## The rule
 *
 *  1. Every deletion of a page that is kept is NOTED, pending and with the hash of the row it is about to erase, before a file goes. It is
 *     PUBLISHED, with its place in the order, after the removals. The old bytes are refused from the moment the file is gone.
 *  2. A page is answered `200` only when its deletions are on record. The page sent again publishes the note and never takes its hash away.
 *  3. A row is looked at again right before its removal: a file re-created meanwhile stays, and another version's hash goes into the note. A file
 *     the member may no longer delete stays too: the deletion is declined, and its note goes.
 *  4. A note that nobody finishes is settled by the LIVE ROW at its path, never by the disk, because the row is what a removal takes last:
 *     a row there, and the note is dropped (the page comes again); none, and it is published as what it is, the member's deletion.
 *     A row of ANOTHER file came after the removal. The file stays, for the sweep and for the page sent again, and the deletion goes on record with
 *     the hash of what was erased. A version of the deletion's issuer that the deletion names is no other file: it goes.
 *  5. An own deletion and a member's of one path are two statements: neither takes the other's note.
 *  6. An instance that passes nothing on keeps no name of the deleted file, at any step.
 *
 * What a page does beside itself, with one path twice, and longer than one write is `a-page-of-relayed-deletions-is-applied-whole-and-in-its-order-db`.
 *
 * ## How the case is reached
 *
 * The database is real. `at()` (`_relayed-deletions.mjs`) stands before or after one write of the collections and lets a case fail it or do something
 * in between.
 *
 * Run: node --test testing/standalone/a-relayed-deletion-keeps-its-hash-when-a-store-fails-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { PEER } from './_pull-door.mjs';
import {
  DELETED_AT, LATER, LONG_AGO, SOMEONE, assertUploadsStay, at, closeRelayedDeletions, deliver, door, down, hashOf, leaveUnreached, liveRow, note,
  openRelayedDeletions, refuses, rowOf, rowsOf, seedFile, sentToAMember, servedPaths, sweep, tombs, upload,
} from './_relayed-deletions.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** One space per case. */
const SPACES = ['publish', 'partway', 'whole', 'wipe', 'changed', 'declined', 'recreated', 'again', 'tookback', 'race', 'back', 'upload', 'uploadswept', 'nothing', 'folder', 'two', 'leaf'];

describe('a relayed deletion keeps its hash when a store fails', { skip }, () => {
  before(() => openRelayedDeletions('relaynote', SPACES));
  after(closeRelayedDeletions);

  it('the record of the deletions fails once: the old bytes are refused from then on, and the page sent again completes the record', async () => {
    const S = 'publish';
    const own = await seedFile(S, 'a.txt');
    const others = await seedFile(S, 'b.txt', { author: SOMEONE, deliveredBy: PEER });
    const stopped = at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, 'a.txt', 'b.txt')).code, 503);
    assert.ok(stopped.reached());
    assert.equal(door.localFileExists(S, 'a.txt'), false, 'fixture: the file is still there');
    assert.equal(await refuses(S, 'a.txt', own), true, 'the erased bytes are accepted before the page comes again');
    assert.deepEqual(await servedPaths(S), [], 'a deletion that is only noted is passed on');

    assert.equal((await deliver(S, 'a.txt', 'b.txt')).code, 200);
    for (const [p, hash, via] of [['a.txt', own, undefined], ['b.txt', others, PEER]]) {
      const row = await rowOf(S, p);
      assert.deepEqual({ hash: row.contentHash, via: row.storedVia, issuer: row.issuer, origin: row.origin, deletedAt: row.deletedAt, pending: row.pending, placed: typeof row.positionAt },
        { hash, via, issuer: PEER, origin: 'relayed', deletedAt: DELETED_AT, pending: undefined, placed: 'string' }, p);
      assert.equal(await refuses(S, p, hash), true, `the erased bytes of ${p} are accepted after the page came again`);
    }
    assert.deepEqual(await servedPaths(S), ['a.txt', 'b.txt']);
  });

  it('a later removal of the page fails: what went before it keeps its hash, and the sweep settles each by its row', async () => {
    const S = 'partway';
    const one = await seedFile(S, 'one.txt');
    const two = await seedFile(S, 'two.txt');
    const stopped = at('row', S, { path: 'two.txt', before: () => { throw down(); } });
    assert.equal((await deliver(S, 'one.txt', 'two.txt')).code, 503);
    assert.ok(stopped.reached());
    assert.ok(await liveRow(S, 'two.txt'), 'fixture: the row went before the failure');
    assert.equal(await refuses(S, 'one.txt', one), true);

    await sweep(S);
    const settled = await rowOf(S, 'one.txt');
    assert.deepEqual({ hash: settled?.contentHash, issuer: settled?.issuer, origin: settled?.origin, deletedAt: settled?.deletedAt, pending: settled?.pending },
      { hash: one, issuer: PEER, origin: 'relayed', deletedAt: DELETED_AT, pending: undefined }, 'the sweep made another deletion of it');
    assert.equal(await rowOf(S, 'two.txt'), null, 'a removal that did not end is on record: its row would stay for ever');
    assert.ok(await liveRow(S, 'two.txt'));

    assert.equal((await deliver(S, 'one.txt', 'two.txt')).code, 200);
    assert.equal(await liveRow(S, 'two.txt'), null);
    assert.equal((await rowOf(S, 'two.txt')).contentHash, two);
    assert.deepEqual(await servedPaths(S), ['one.txt', 'two.txt']);
  });

  it('a page that stopped at its note leaves the file whole: the sweep drops the note, and the page does all of it', async () => {
    const S = 'whole';
    const hash = await seedFile(S, 'w.txt');
    await door.coll(S, 'file_tombstones').insertOne(note(S, 'w.txt', hash));
    assert.equal(await refuses(S, 'w.txt', hash), false, 'the bytes of a file that stands are refused');
    await sweep(S);
    assert.deepEqual(await rowsOf(S), []);
    assert.equal(door.localFileExists(S, 'w.txt'), true, 'the sweep removed a file');
    assert.equal((await deliver(S, 'w.txt')).code, 200);
    assert.equal((await rowOf(S, 'w.txt')).contentHash, hash);
  });

  it('the space is wiped between the removal and the record: nothing comes back, the page is not answered 200, and its repeat is', async () => {
    const S = 'wipe';
    await seedFile(S, 'x.txt');
    const wiped = at('row', S, { path: 'x.txt', after: () => tombs.forgetFileTombstonesOf(S) });
    const first = await deliver(S, 'x.txt');
    assert.ok(wiped.reached());
    assert.notEqual(first.code, 200, 'the member was told that its deletion is on record');
    assert.ok(first.code >= 409, `an answer that is not to be tried again: ${first.code}`);
    assert.deepEqual(await rowsOf(S), [], 'a deletion of the time before the wipe came back');
    assert.equal((await deliver(S, 'x.txt')).code, 200);
    assert.deepEqual(await servedPaths(S), ['x.txt']);
  });

  it('a file that changes between the note and its removal: the hash is that of what was erased, and a re-created file stays', async () => {
    const S = 'changed';
    await seedFile(S, 'edit.txt');
    await seedFile(S, 'newer.txt');
    let edited;
    const noted = at('note', S, { after: async () => {
      edited = await seedFile(S, 'edit.txt', { text: 'edited meanwhile' });
      await seedFile(S, 'newer.txt', { text: 'the member\'s new version', seq: 9 });
    } });
    assert.equal((await deliver(S, 'edit.txt', 'newer.txt')).code, 200);
    assert.ok(noted.reached(), 'nothing was noted before the removal');
    assert.equal(await liveRow(S, 'edit.txt'), null);
    assert.equal((await rowOf(S, 'edit.txt')).contentHash, edited, 'the hash is not that of the bytes that were erased');
    assert.equal(door.localFileExists(S, 'newer.txt') && (await liveRow(S, 'newer.txt'))?.seq, 9, 'a newer version than the deletion names was removed');
    assert.deepEqual(await servedPaths(S), ['edit.txt', 'newer.txt']);
  });

  it('a file that becomes another author\'s between the note and its removal: the deletion is declined, and its note goes with it', async () => {
    const S = 'declined';
    await seedFile(S, 'x.txt');
    // Not delivered by the peer: it is neither the author's own deletion nor this space's upstream any more.
    const noted = at('note', S, { after: () => seedFile(S, 'x.txt', { text: 'somebody else wrote this', author: SOMEONE }) });
    const answer = await deliver(S, 'x.txt');
    assert.ok(noted.reached(), 'nothing was noted before the removal');
    assert.equal(answer.code, 200);
    assert.equal(answer.body.declined, 1, JSON.stringify(answer.body));
    assert.deepEqual(await rowsOf(S), [], 'the note of a declined deletion stayed');
    await sweep(S);
    assert.deepEqual(await rowsOf(S), [], 'the sweep made a deletion of a declined one');
    assert.ok(door.localFileExists(S, 'x.txt') && await liveRow(S, 'x.txt'), 'a declined deletion removed the file');
    assert.deepEqual(await sentToAMember(S), { pulled: [], pushed: [] });
  });

  it('a file re-created between two tries stays, and the note keeps the hash of what was erased', async () => {
    const S = 'recreated';
    const old = await seedFile(S, 'r.txt');
    at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, 'r.txt')).code, 503);
    await seedFile(S, 'r.txt', { text: 'the new version', seq: 9 });
    assert.equal((await deliver(S, 'r.txt')).code, 200);
    assert.equal((await liveRow(S, 'r.txt'))?.seq, 9);
    assert.equal((await rowOf(S, 'r.txt')).contentHash, old);
  });

  it('the file came back in the version the deletion names: the page sent again erases it, and the hash is the newer one', async () => {
    const S = 'again';
    await seedFile(S, 'g.txt');
    at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, 'g.txt')).code, 503);
    const back = await seedFile(S, 'g.txt', { text: 'other bytes of the same version' });
    assert.equal((await deliver(S, 'g.txt')).code, 200);
    assert.equal(await liveRow(S, 'g.txt'), null);
    assert.equal((await rowOf(S, 'g.txt')).contentHash, back);
  });

  it('a file uploaded after the removal stays when the page comes again, and the record has the hash of what was erased', async () => {
    const S = 'upload';
    const erased = {};
    for (const p of Object.keys(LATER)) erased[p] = await seedFile(S, p);
    at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, ...Object.keys(LATER))).code, 503);
    await upload(S);
    const again = await deliver(S, ...Object.keys(LATER));
    assert.equal(again.code, 200);
    await assertUploadsStay(S, 'the page sent again');
    assert.deepEqual(Object.fromEntries((await rowsOf(S)).map(r => [r.path, r.contentHash])), erased);
    assert.deepEqual(await servedPaths(S), Object.keys(LATER).sort());
    assert.deepEqual((await rowsOf(S)).filter(r => 'nothingToErase' in r || 'settleAt' in r), [], 'a published deletion carries what only its note says');
  });

  it('a file uploaded after the removal stays when the sweep comes first, which puts the deletion on record with its hash', async () => {
    const S = 'uploadswept';
    const erased = {};
    for (const p of Object.keys(LATER)) erased[p] = await seedFile(S, p);
    at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, ...Object.keys(LATER))).code, 503);
    await upload(S);
    await sweep(S);
    assert.deepEqual(Object.fromEntries((await rowsOf(S)).map(r => [r.path, r.contentHash])), erased, 'the sweep lost what was erased');
    assert.equal((await deliver(S, ...Object.keys(LATER))).code, 200);
    await assertUploadsStay(S, 'the page after the sweep');
    assert.deepEqual(await servedPaths(S), Object.keys(LATER).sort());
  });

  it('a deletion that found no file here: one uploaded before the page comes again stays, and the version it names does not', async () => {
    const S = 'nothing';
    at('publish', S, { before: () => { throw down(); } });
    assert.equal((await deliver(S, ...Object.keys(LATER), 'named.txt')).code, 503);
    assert.deepEqual(await sentToAMember(S), { pulled: [], pushed: [] }, 'a member is sent a deletion that is only noted');
    await upload(S);
    const named = await seedFile(S, 'named.txt');
    assert.equal((await deliver(S, ...Object.keys(LATER), 'named.txt')).code, 200);
    await assertUploadsStay(S, 'the page sent again');
    assert.equal(await liveRow(S, 'named.txt'), null, 'the version that the deletion names stayed');
    const rows = await rowsOf(S);
    assert.deepEqual(rows.filter(r => r.contentHash !== undefined).map(r => [r.path, r.contentHash]), [['named.txt', named]]);
    assert.deepEqual(rows.filter(r => r.pending || 'nothingToErase' in r), []);

    // What only this instance knows stays here, also when a row on record still carries it.
    await door.coll(S, 'file_tombstones').updateMany({}, { $set: { nothingToErase: true, settleAt: LONG_AGO } });
    for (const [way, sent] of Object.entries(await sentToAMember(S))) {
      assert.equal(sent.length, rows.length, way);
      for (const t of sent) assert.deepEqual(Object.keys(t).sort(), ['_id', 'deletedAt', 'issuer', 'path', 'rowSeq', 'spaceId'], `${way}: a member is sent a field of this instance's own`);
    }
  });

  it('a note that its page took back while the sweep was about to publish it is not written again', async () => {
    const S = 'tookback';
    await door.coll(S, 'file_tombstones').insertOne(note(S, 'n.txt', hashOf('n')));
    const publishing = at('publish', S, { before: () => door.coll(S, 'file_tombstones').deleteOne({ _id: 't-n.txt' }) });
    await sweep(S);
    assert.ok(publishing.reached(), 'fixture: the sweep published nothing');
    assert.deepEqual(await rowsOf(S), [], 'a deletion that was not applied here is on record');
  });

  it('the page comes again while the sweep is about to drop its note: the renewed note stays', async () => {
    const S = 'race';
    const hash = await seedFile(S, 'c.txt');
    await door.coll(S, 'file_tombstones').insertOne(note(S, 'c.txt', hash));
    const dropping = at('drop', S, { before: async () => {
      at('publish', S, { before: () => { throw down(); } });
      assert.equal((await deliver(S, 'c.txt')).code, 503);
    } });
    await sweep(S);
    assert.ok(dropping.reached(), 'fixture: the sweep dropped nothing');
    assert.equal(await liveRow(S, 'c.txt'), null, 'fixture: the page did not remove the file');
    assert.equal(await refuses(S, 'c.txt', hash), true, 'the sweep took the note of a page that had begun again');
  });

  it('the file comes back, and the page with it, while the sweep is about to publish its note: the deletion is not on record before the file goes', async () => {
    const S = 'back';
    await door.coll(S, 'file_tombstones').insertOne(note(S, 'v.txt', hashOf('first')));
    const publishing = at('publish', S, { before: async () => {
      await seedFile(S, 'v.txt');
      at('row', S, { path: 'v.txt', before: () => { throw down(); } });
      assert.equal((await deliver(S, 'v.txt')).code, 503);
    } });
    await sweep(S);
    assert.ok(publishing.reached(), 'fixture: the sweep published nothing');
    assert.ok(await liveRow(S, 'v.txt'), 'fixture: the page removed the row');
    assert.deepEqual(await servedPaths(S), [], 'a deletion is on record although its file stands: the page would never be applied again');
    assert.equal((await deliver(S, 'v.txt')).code, 200);
    assert.equal(await liveRow(S, 'v.txt'), null);
  });

  it('a folder, or bytes without a row, at the path of a note: its row is gone, so the sweep publishes it', async () => {
    const S = 'folder';
    fs.mkdirSync(path.join(door.localFilesRoot(S), 'f.txt'), { recursive: true });
    door.writeLocalFile(S, 'bytes.txt', 'nobody\'s bytes');
    await door.coll(S, 'file_tombstones').insertMany([note(S, 'f.txt', hashOf('f')), note(S, 'bytes.txt', hashOf('b'))]);
    await sweep(S);
    assert.deepEqual(await servedPaths(S), ['bytes.txt', 'f.txt']);
  });

  it('an own deletion of the same path leaves the member\'s note, and the member\'s does not stand for the own one', async () => {
    const S = 'two';
    const { deleteFileCascade } = await import('../../server/dist/files/delete-cascade.js');
    await door.coll(S, 'file_tombstones').insertOne(note(S, 'p.txt', hashOf('what the member erased')));
    await seedFile(S, 'p.txt', { seq: 12 });
    await deleteFileCascade(S, 'p.txt');
    const both = await rowsOf(S);
    assert.deepEqual(both.map(r => [r.origin, r.pending]).sort(), [['own', undefined], ['relayed', true]]);
    await sweep(S);
    assert.deepEqual((await rowsOf(S)).map(r => [r.origin, r.issuer === PEER, r.pending]).sort(), [['own', false, undefined], ['relayed', true, undefined]]);
  });

  it('an instance that passes nothing on writes no name of the deleted file, at any step', async () => {
    const S = 'leaf';
    await seedFile(S, 'l1.txt'); await seedFile(S, 'l2.txt');
    door.configure({ lateral: false });
    try {
      const steps = [at('note', S, {}), at('publish', S, {})];
      const stopped = at('row', S, { path: 'l2.txt', before: () => { throw down(); } });
      assert.equal((await deliver(S, 'l1.txt', 'l2.txt')).code, 503);
      assert.ok(stopped.reached());
      assert.equal((await deliver(S, 'l1.txt', 'l2.txt')).code, 200);
      assert.deepEqual(steps.map(s => s.reached()), [false, false]);
      assert.deepEqual(await rowsOf(S), []);
      assert.equal(await liveRow(S, 'l2.txt'), null);
    } finally { leaveUnreached(); door.configure({ lateral: true }); }
  });
});
