/**
 * A link added to a file while the file is moved is kept (bundle-497, Q-1208).
 *
 * ## The defect
 *
 * A move copied the links of the old path to the new one, moved the records in one transaction, and then removed every link of the old path. A
 * link added after the copy was removed with the rest, with a deletion mark that peers take over. A move that stopped while it removed them and
 * was finished later copied the rest that was left over the whole set at the new path.
 *
 * ## The rule
 *
 * The link is added right after the move has read the links (`afterLinkRead`), or the whole move lands inside the call that adds it. Afterwards
 * the link stands at the new path only, or the call was refused and it stands nowhere. A finish adds what is left and removes nothing.
 *
 * What stays open on this line: a link REMOVED while the record is still at the old path can come back at the new one.
 *
 * ## Seen red
 *
 * On v6.5.10 (2b2362b1d): 4 of the first 6 cases. Green there: the control and the link whose entity is gone. The two cases with an upload over
 * the new path of a stopped move were red on f45ab3fcd: giving the move up took every link off the file. The three about another file at the new
 * path and about a removed link were red on 58d9eb438, which carried the old path's links there again. The one about another file at the old path was
 * red on b56e2e730, which removed links there when it gave the move up; the two with an upload over the new path name both paths since then.
 *
 * Run: node --test testing/standalone/a-link-added-during-a-files-move-is-kept-db.test.js
 * (a server build, the test MongoDB, and a private IPv4 on the host)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'movelinks';
const [HELD, OTHER, NEW] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

let acts, links, markers, finish, walk, timing, proto;
let undo = [];

const targets = async (from) => (await acts.door.coll(S, 'links').find({ from }).toArray()).map(r => r.to).sort();
const mark = (from, to) => acts.door.coll(S, 'tombstones').findOne({ _id: links.linkIdFor(from, 'file', to, 'entity') });
const live = async (id) => { const row = await acts.door.coll(S, 'files').findOne({ _id: id }); return row && !row.deletedAt ? row : null; };
const add = (from, to) => links.addLink(S, from, 'file', to, 'entity');

async function seedLinked(path, tos = [HELD]) {
  await acts.seed(path, { description: 'as seeded', seq: 1 });
  for (const to of tos) await add(path, to);
}

/** Run `other` once, right after the first read of whole rows of `part` that names each of `paths`, whoever makes it. Answers whether it ran. */
function afterRead(part, paths, other) {
  const { find } = proto;
  let ran = false;
  proto.find = function (...args) {
    const cursor = find.apply(this, args);
    const asked = JSON.stringify(args[0] ?? {});
    if (this.collectionName !== `${S}_${part}` || !paths.every(p => asked.includes(JSON.stringify(p)))) return cursor;
    const { toArray } = cursor;
    cursor.toArray = async () => {
      const rows = await toArray.call(cursor);
      if (!ran) { ran = true; await other(); }
      return rows;
    };
    return cursor;
  };
  undo.push(() => { proto.find = find; });
  return () => ran;
}
const afterLinkRead = (path, other) => afterRead('links', [path], other);

async function moved(src, dst) {
  const a = await acts.move('REST', src, dst);
  assert.ok(!acts.failed(a), `the move was refused: ${JSON.stringify(a.body ?? a.text)}`);
}

describe('a link added during a file\'s move is kept', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'movelinks', space: S });
    links = await import('../../server/dist/brain/links.js');
    markers = await import('../../server/dist/files/move-markers.js');
    finish = await import('../../server/dist/files/finish-owed-moves.js');
    walk = await import('../../server/dist/util/housekeeping-walk.js');
    timing = await import('../../server/dist/files/move-timing.js');
    proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
  });
  after(async () => { timing?.setMoveTimingForTest(null); await acts?.close(); });
  beforeEach(async () => {
    await acts.reset();
    for (const part of ['links', 'entities', 'media_jobs', 'tombstones']) await acts.door.coll(S, part).deleteMany({});
    await acts.door.coll(S, 'entities').insertMany([HELD, OTHER, NEW].map((_id, i) => (
      { _id, spaceId: S, name: `E${i}`, type: 'thing', tags: [], createdAt: '2026-09-01T00:00:00.000Z', seq: i + 1, author: { instanceId: 'x', instanceLabel: 'x' } })));
  });
  afterEach(() => { for (const f of undo.reverse()) f(); undo = []; timing.setMoveTimingForTest(null); });

  it('control: a move that nobody meets takes all links along', async () => {
    await seedLinked('a.txt', [HELD, OTHER]);
    await moved('a.txt', 'b.txt');
    assert.deepEqual({ old: await targets('a.txt'), new: await targets('b.txt') }, { old: [], new: [HELD, OTHER] });
  });

  for (const [which, src, dst, path, to, cut] of [
    ['a file', 'a.txt', 'b.txt', 'a.txt', 'b.txt', false],
    ['a file in the second batch of a folder', 'dir', 'moved', 'dir/b.txt', 'moved/b.txt', true],
  ]) {
    it(`${which}: a link added after the links were read stands at the new path`, async () => {
      if (cut) { timing.setMoveTimingForTest({ txnBytes: 1 }); await seedLinked('dir/a.txt'); }
      await seedLinked(path);
      const met = afterLinkRead(path, () => add(path, NEW));
      await moved(src, dst);
      assert.ok(met(), 'fixture: the move never read the links, so nothing met');
      assert.deepEqual({ old: await targets(path), new: await targets(to) }, { old: [], new: [HELD, NEW] });
      assert.equal(await mark(to, NEW), null, 'a link that nobody removed has a deletion mark at the new path');
    });
  }

  /** Move a.txt to b.txt, and the process dies once the record is at the new path and the old links go: `gone` are the ones already removed. */
  async function stopWhileOldLinksGo(gone) {
    const { deleteMany, deleteOne } = proto;
    let stopped = false;
    proto.deleteMany = async function (...args) {
      if (this.collectionName !== `${S}_links` || !await live('b.txt')) return deleteMany.apply(this, args);
      if (!stopped) for (const to of gone) await deleteOne.call(this, { from: 'a.txt', to });
      stopped = true;
      throw new Error('the process died');
    };
    undo.push(() => { proto.deleteMany = deleteMany; });
    const a = await acts.move('REST', 'a.txt', 'b.txt');
    proto.deleteMany = deleteMany;
    assert.ok(stopped, 'fixture: the move never removed an old link, so it did not stop there');
    assert.equal(a.code, 503, `the stopped move was not answered 503: ${JSON.stringify(a.body)}`);
  }

  async function upload(path, content) {
    const up = await acts.post('upload', { query: { path }, body: { content }, headers: { 'content-type': 'application/json' } });
    assert.ok(up.code < 300, `fixture: the upload was refused: ${JSON.stringify(up.body)}`);
  }

  for (const [who, endIt] of [
    ['the move is asked for again', () => acts.move('REST', 'a.txt', 'b.txt')],
    ['the housekeeping clears its marker', () => markers.abandonMove(S, 'a.txt', 'b.txt')],
  ]) {
    it(`a file is uploaded over the new path of a stopped move, and then ${who}: the file keeps its links`, async () => {
      await seedLinked('a.txt', [HELD, OTHER]);
      await stopWhileOldLinksGo([]);
      assert.deepEqual({ old: await targets('a.txt'), new: await targets('b.txt') }, { old: [HELD, OTHER], new: [HELD, OTHER] }, 'fixture: the links are not at both paths');
      await upload('b.txt', 'a new and longer version of the moved file');
      assert.equal(await markers.moveIsOwed(S, 'a.txt', 'b.txt'), false, 'fixture: the move is still owed, so nothing gives it up');
      await endIt();
      assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'fixture: the stopped move was not given up');
      assert.ok(await live('b.txt'), 'the file at the new path lost its record');
      // The links at the old path stay there too: a file can stand at that path again, and giving a move up cannot tell its links from the old ones.
      assert.deepEqual({ old: await targets('a.txt'), new: await targets('b.txt') }, { old: [HELD, OTHER], new: [HELD, OTHER] });
      for (const path of ['a.txt', 'b.txt']) for (const to of [HELD, OTHER]) assert.equal(await mark(path, to), null, `a link that nobody removed has a deletion mark at ${path}`);
    });
  }

  it('another file is uploaded at the old path and linked while a stopped move is given up: it keeps its links', async () => {
    await seedLinked('a.txt', [HELD, OTHER]);
    await stopWhileOldLinksGo([]);
    await upload('b.txt', 'a new and longer version of the moved file');
    // Right after the look at which of the two paths has a record.
    const met = afterRead('files', ['a.txt', 'b.txt'], async () => { await upload('a.txt', 'another file'); await add('a.txt', HELD); await add('a.txt', NEW); });
    await markers.abandonMove(S, 'a.txt', 'b.txt');
    assert.ok(met(), 'fixture: the give-up never looked at the two records, so nothing met');
    assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'fixture: the stopped move was not given up');
    const old = await targets('a.txt');
    for (const to of [HELD, NEW]) assert.ok(old.includes(to), `a link that was added and answered as stored is gone from the other file: ${to}`);
    assert.equal(await mark('a.txt', HELD), null, 'a link that nobody removed has a deletion mark at the old path');
    assert.deepEqual(await targets('b.txt'), [HELD, OTHER]);
  });

  for (const [what, takeAway] of [
    ['deleted', () => acts.del('REST', 'b.txt')],
    ['moved away', () => acts.move('REST', 'b.txt', 'c.txt')],
  ]) {
    it(`the file of a stopped move is ${what} and another file is uploaded there: that file gets none of its links`, async () => {
      await seedLinked('a.txt', [HELD, OTHER]);
      await stopWhileOldLinksGo([]);
      await upload('b.txt', 'a new and longer version of the moved file');
      const away = await takeAway();
      assert.ok(!acts.failed(away), `fixture: the file was not ${what}: ${JSON.stringify(away.body)}`);
      await upload('b.txt', 'another file');
      assert.deepEqual(await targets('b.txt'), [], 'fixture: the other file has links before the move is given up');
      await markers.abandonMove(S, 'a.txt', 'b.txt');
      assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'fixture: the stopped move was not given up');
      assert.deepEqual(await targets('b.txt'), []);
    });
  }

  it('a link is removed from the file of a stopped move before the move is given up: it stays removed', async () => {
    await seedLinked('a.txt', [HELD, OTHER]);
    await stopWhileOldLinksGo([]);
    await upload('b.txt', 'a new and longer version of the moved file');
    assert.equal(await links.removeLink(S, links.linkIdFor('b.txt', 'file', HELD, 'entity')), true, 'fixture: the link was not there to be removed');
    await markers.abandonMove(S, 'a.txt', 'b.txt');
    assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'fixture: the stopped move was not given up');
    assert.deepEqual(await targets('b.txt'), [OTHER]);
    assert.ok(await mark('b.txt', HELD), 'the removal lost its deletion mark, so a peer brings the link back');
  });

  it('a move that stopped while it removed the old links is finished: all links stand at the new path', async () => {
    await seedLinked('a.txt', [HELD, OTHER]);
    await stopWhileOldLinksGo([HELD]);
    const runner = walk.createHousekeepingWalk({ storeAnswers: async () => true });
    await runner.eachSpace('TTL sweep: finishing interrupted file moves', [{ id: S }], () => finish.finishOwedMoves(S, new Date(Date.now() + 24 * 3_600_000)));
    assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'fixture: the move was not finished');
    assert.deepEqual({ old: await targets('a.txt'), new: await targets('b.txt') }, { old: [], new: [HELD, OTHER] });
    assert.equal(await mark('b.txt', HELD), null, 'a link that nobody removed has a deletion mark at the new path');
  });

  it('strict linkage: a link added during the move whose entity is gone by then is not carried', async () => {
    await seedLinked('a.txt');
    // The space says nothing about strict linkage, which means strict.
    const met = afterLinkRead('a.txt', async () => { await add('a.txt', NEW); await acts.door.coll(S, 'entities').deleteOne({ _id: NEW }); });
    await moved('a.txt', 'b.txt');
    assert.ok(met(), 'fixture: the move never read the links, so nothing met');
    assert.deepEqual({ old: await targets('a.txt'), new: await targets('b.txt') }, { old: [], new: [HELD] });
  });

  it('a link is written by a call that read the file before the move and ends after it: it is refused for the file, and no row hangs off the old path', async () => {
    await seedLinked('a.txt');
    // The call has read the file; the whole move runs before it writes its row.
    const { bulkWrite } = proto;
    let met = false;
    proto.bulkWrite = async function (...args) {
      if (!met && this.collectionName === `${S}_links`) { met = true; await moved('a.txt', 'b.txt'); }
      return bulkWrite.apply(this, args);
    };
    undo.push(() => { proto.bulkWrite = bulkWrite; });
    const outcome = await add('a.txt', NEW).then(() => 'stored', err => err);
    assert.ok(met, 'fixture: the call never wrote a row, so nothing met');
    assert.deepEqual(await targets('a.txt'), [], 'a link hangs off a path without a file');
    assert.notEqual(outcome, 'stored', 'the caller was told that the link is stored');
    assert.notEqual(outcome.code, 'link_target_removed', 'the refusal blames the entity, which is there');
    assert.deepEqual(await targets('b.txt'), [HELD]);
  });
});
