/**
 * A page of a member's file deletions is applied whole and in its order: a second time beside itself, with one path twice, and longer than one write (Q-1226).
 *
 * ## The rule
 *
 *  1. Pages of one space are applied one after another: the same page a second time finds what the first one left.
 *  2. A deletion that found no file looks again once it is noted, because from then on the version it names is refused.
 *  3. Two deletions of one path in one page: the first removes the file. What lands at the path after that is another file for the second, and
 *     stays, unless it is a version of the deletion's issuer that the second one names.
 *  4. A page longer than one write that stops between two of them is not on record: sent again, every deletion of it is, with the hash of what was erased.
 *
 * What a store failure at one step leaves of a single deletion is `a-relayed-deletion-keeps-its-hash-when-a-store-fails-db`.
 *
 * Run: node --test testing/standalone/a-page-of-relayed-deletions-is-applied-whole-and-in-its-order-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { eventually } from './_write-faults.mjs';
import {
  LATER, assertUploadsStay, at, closeRelayedDeletions, deliver, deliverPage, door, down, hashOf, liveRow, openRelayedDeletions, refuses, rowOf, rowsOf,
  seedFile, servedPaths, tombs, upload, wire,
} from './_relayed-deletions.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** One space per case. */
const SPACES = ['twice', 'overlap', 'late', 'between', 'slices'];

describe('a page of relayed deletions is applied whole and in its order', { skip }, () => {
  before(() => openRelayedDeletions('relaypage', SPACES));
  after(closeRelayedDeletions);

  it('the same page twice at once is one record, with the hash and one place', async () => {
    const S = 'twice';
    const hash = await seedFile(S, 't.txt');
    assert.deepEqual((await Promise.all([deliver(S, 't.txt'), deliver(S, 't.txt')])).map(a => a.code), [200, 200]);
    const [row, ...more] = await rowsOf(S);
    assert.deepEqual([more.length, row.contentHash, typeof row.positionAt, row.pending], [0, hash, 'string', undefined]);
    assert.equal((await deliver(S, 't.txt')).code, 200);
    assert.equal((await rowOf(S, 't.txt')).positionAt, row.positionAt, 'a deletion that is on record was given a second place');
  });

  it('the same page a second time beside itself, and a file uploaded once the first has removed the old one: it stays, and so does the hash of what was erased', async () => {
    const S = 'overlap';
    const erased = await seedFile(S, 'o.txt');
    let second, open;
    const gate = new Promise(resolve => { open = resolve; });
    at('note', S, { before: async () => {
      // The second one has read the file when it stands here. One that waits for its turn does not come here, and the wait ends.
      const beside = at('note', S, { before: () => gate });
      second = deliver(S, 'o.txt');
      await eventually(() => beside.reached(), 3_000);
    } });
    try {
      assert.equal((await deliver(S, 'o.txt')).code, 200);
      await seedFile(S, 'o.txt', { text: 'uploaded meanwhile', ...LATER['bytes.txt'] });
    } finally { open(); }
    assert.equal((await second).code, 200);
    assert.ok(door.localFileExists(S, 'o.txt') && await liveRow(S, 'o.txt'), 'the file uploaded after the removal was erased by the second one');
    assert.deepEqual((await rowsOf(S)).map(r => [r.contentHash, r.pending]), [[erased, undefined]]);
  });

  it('a version that a deletion of the page names, landing before the deletion is noted, does not stay', async () => {
    const S = 'late';
    await seedFile(S, 'p.txt', { seq: 5 });
    let nine;
    const noting = at('note', S, { before: async () => {
      nine = await seedFile(S, 'p.txt', { text: 'version nine', seq: 9 });
      await seedFile(S, 'new.txt');
    } });
    // Two deletions of one path, of version 5 and of version 9, and one of a file that is not here yet.
    const page = [{ ...wire(S, 'p.txt'), _id: 't-five', rowSeq: 5 }, { ...wire(S, 'p.txt'), _id: 't-nine', rowSeq: 9 }, wire(S, 'new.txt')];
    assert.equal((await deliverPage(S, page)).code, 200);
    assert.ok(noting.reached());
    for (const p of ['p.txt', 'new.txt']) {
      assert.deepEqual([door.localFileExists(S, p), await liveRow(S, p)], [false, null], `the deletion of ${p} is on record, and its file stays for ever`);
    }
    assert.equal((await door.coll(S, 'file_tombstones').findOne({ _id: 't-nine' })).contentHash, nine);
    assert.deepEqual(await servedPaths(S), ['new.txt', 'p.txt', 'p.txt']);
  });

  it('two deletions of one path in one page, and a new file landing between them: it stays, and the version that the second one names goes', async () => {
    const S = 'between';
    const paths = [...Object.keys(LATER), 'named.txt'];
    for (const p of paths) await seedFile(S, p, { seq: 5 });
    await seedFile(S, 'middle.txt');
    let nine;
    // The page removes in its order: the first deletion of every path is done when this one begins, and no second one is.
    const between = at('row', S, { path: 'middle.txt', before: async () => {
      for (const p of paths) assert.equal(await liveRow(S, p), null, `fixture: ${p} was not removed yet`);
      await upload(S);
      nine = await seedFile(S, 'named.txt', { text: 'version nine', seq: 9 });
    } });
    const deletion = (p, rowSeq) => ({ ...wire(S, p), _id: `t-${p}-${rowSeq}`, rowSeq });
    const page = [...paths.map(p => deletion(p, 5)), wire(S, 'middle.txt'), ...paths.map(p => deletion(p, 9))];
    assert.equal((await deliverPage(S, page)).code, 200);
    assert.ok(between.reached());
    await assertUploadsStay(S, 'the second deletion of the path');
    for (const p of Object.keys(LATER)) {
      assert.equal(await refuses(S, p, hashOf(`uploaded later to ${p}`)), false, `the bytes of the new file at ${p} are refused from now on`);
    }
    assert.deepEqual([door.localFileExists(S, 'named.txt'), await liveRow(S, 'named.txt')], [false, null], 'the version that the second deletion names stayed');
    assert.equal((await door.coll(S, 'file_tombstones').findOne({ _id: 't-named.txt-9' })).contentHash, nine);
    assert.equal((await servedPaths(S)).length, page.length, 'a deletion of the page is not on record');
  });

  it('a page longer than one write, stopped between two: every deletion ends on record with its hash', async () => {
    const S = 'slices';
    const paths = Array.from({ length: tombs.FILE_TOMBSTONE_PAGE + 2 }, (_, i) => `s${String(i).padStart(4, '0')}.txt`);
    const hashes = new Map();
    for (const p of paths) hashes.set(p, await seedFile(S, p));
    const stopped = at('publish', S, { nth: 2, before: () => { throw down(); } });
    assert.equal((await deliver(S, ...paths)).code, 503);
    assert.ok(stopped.reached());
    assert.equal((await rowsOf(S)).length, paths.length, 'a deletion of the page is not even noted');
    assert.equal((await deliver(S, ...paths)).code, 200);
    const rows = await rowsOf(S);
    assert.deepEqual(rows.filter(r => r.pending || r.contentHash !== hashes.get(r.path) || !r.positionAt).map(r => r.path), []);
    assert.equal(rows.length, paths.length);
  });
});
