/**
 * An edge that names a file follows the file when it moves (Q-894).
 *
 * ## What it prevents
 *
 * A file's id is its path. A move carried its record, its derived rows, its links and its jobs, and no edge: an edge that named the old path named no
 * file any more, and a file uploaded there later inherited it.
 *
 * ## The rule
 *
 *  - After a move of a file or a folder, every edge that named a moved file or a row derived from it, at EITHER end, names it at the new path. An edge
 *    written here is stored under the id its new ends derive, with a tombstone for the old id; an edge another instance wrote is changed in place and keeps
 *    its id. Where the new path already holds the same edge, one stays. A fork follows its subject.
 *  - The edges move after the records, in bounded transactions. A move that stops before or between them is still owed, every edge is at exactly one of
 *    the two paths, and the retry or housekeeping finishes it.
 *  - A move that is given up leaves no edge at a new path its record did not reach.
 *
 * Every case drives the real doors and the real cascade; a fault is an error the driver produced.
 *
 * Run: node --test testing/standalone/a-files-edges-follow-its-move-db.test.js
 * (requires a prior `npm run build` in server/, the test MongoDB, and a private IPv4 on the host)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { driverWriteFailures, loseNextCommitReply } from './_write-faults.mjs';
import { initForkFixtures, seedFork } from './_fork-kinds.mjs';
import { edgesOf, failEdgeWrite } from './_file-edges.mjs';
import { isFeedMarkerRow } from './_feed-marker-row.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'edgemove';
const T0 = '2026-09-01T00:00:00.000Z';
const LATER = () => new Date(Date.now() + 24 * 3_600_000);

let acts, edges, F, markers, finish, walk, timing, queue, upsertEdge, updateEdgeById, space;

const body = (a) => JSON.stringify(a.body ?? a.text);
const moved = (a) => assert.ok(!acts.failed(a), `the move was refused: ${body(a)}`);
const derived = (id, parentFileId) => ({ _id: id, spaceId: S, path: id, parentFileId, content: 'c', tags: [], createdAt: T0, updatedAt: T0, sizeBytes: 1 });

/** Hold that the move `src` to `dst` is over: an edge the mover leaves behind and the owed question counts would keep it owed for ever. */
async function isFinished(src, dst) {
  assert.equal(await markers.moveMarkerOf(S, src, dst), undefined, 'the finished move kept its marker');
  assert.equal(await markers.moveIsOwed(S, src, dst), false, 'the finished move is still owed');
}

/** Let one transaction of the move take `n` edges. */
function edgesATransaction(n) {
  assert.ok('edgesPerTxn' in timing.moveTiming(), 'a move has no figure for the edges of one transaction: it does not carry them in bounded slices');
  timing.setMoveTimingForTest({ edgesPerTxn: n });
}

/** An embed job for the edge `e`, with `state` on it. */
async function embedJobFor(e, state) {
  await queue.enqueueEmbedJob(S, 'edge', e._id, { priority: queue.EMBED_PRIORITY.write });
  const { matchedCount } = await acts.door.coll(S, 'embed_jobs').updateOne({ recordId: e._id }, { $set: state });
  assert.equal(matchedCount, 1, 'fixture: the edge has no embed job');
}
/** An unresolved version of the edge `subject` that says what it says, but for `x`. Returns the stored row. */
async function versionOf({ _id, seq, from, to, label, fromKind, toKind, validFrom }, description, x = {}) {
  const row = await seedFork(acts.door, S, 'edge', _id, seq, { from, to, label, fromKind, toKind, ...(validFrom ? { validFrom } : {}), description, ...x });
  // An entity end carries no kind; the driver stores a field that is undefined as null.
  const absent = Object.fromEntries(['fromKind', 'toKind'].filter(k => row[k] === undefined).map(k => [k, '']));
  if (Object.keys(absent).length > 0) await acts.door.coll(S, 'edges').updateOne({ _id: row._id }, { $unset: absent });
  return row;
}
/** What a version must share with its subject to be kept: its ends, their kinds, the label and the start of the period. */
const identityOf = ({ from, to, fromKind, toKind, label, validFrom }) => ({ from, to, fromKind, toKind, label, validFrom });

/** The edges the embed queue holds a job for, sorted. */
const embedJobs = async () => (await acts.door.coll(S, 'embed_jobs').find({ recordType: 'edge' }).toArray()).map(j => j.recordId).sort();

/** A repeatable source of numbers in [0, 1): the same seed draws the same run (mulberry32). */
function random(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One housekeeping pass over the space, inside a walk as production runs it. */
async function housekeeping() {
  let outcome;
  const runner = walk.createHousekeepingWalk({ storeAnswers: async () => true });
  await runner.eachSpace('TTL sweep: finishing interrupted file moves', [{ id: S }], async () => { outcome = await finish.finishOwedMoves(S, LATER()); });
  return outcome;
}

/** Stop the move `src` to `dst` at the `n`th transaction that writes edges, and hold that it is answered and stored as owed. */
async function stopAtEdges(src, dst, n) {
  const fault = failEdgeWrite(acts.door, S, 'insertMany', n, F.storeGone.single);
  let a;
  try { a = await acts.move('REST', src, dst); } finally { fault.restore(); }
  assert.equal(fault.fired(), 1, `the move wrote edges fewer than ${n} time(s): it does not carry them`);
  assert.equal(acts.statusOf(a), 503, `the stopped move was not answered 503: ${body(a)}`);
  assert.equal((a.body ?? a.sc).code, 'move_still_owed', body(a));
  assert.equal(await markers.moveIsOwed(S, src, dst), true, 'a move whose edges are still at the old path is not owed');
}

describe('a file\'s edges follow its move (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'edgemove', space: S });
    edges = await edgesOf(acts.door, S);
    F = await driverWriteFailures('ythril_harness_edgemove');
    await initForkFixtures();
    markers = await import('../../server/dist/files/move-markers.js');
    finish = await import('../../server/dist/files/finish-owed-moves.js');
    walk = await import('../../server/dist/util/housekeeping-walk.js');
    timing = await import('../../server/dist/files/move-timing.js');
    queue = await import('../../server/dist/brain/embed-queue.js');
    ({ upsertEdge, updateEdgeById } = await import('../../server/dist/brain/edges.js'));
    space = (await import('../../server/dist/config/loader.js')).getConfig().spaces.find(s => s.id === S);
  });
  after(async () => { timing?.setMoveTimingForTest(null); await acts?.close(); });
  beforeEach(async () => { await acts.reset(); await acts.links.reset(); await edges.reset(); await acts.door.coll(S, 'embed_jobs').deleteMany({}); });
  afterEach(() => { timing.setMoveTimingForTest(null); });

  for (const via of ['REST', 'TOOL', 'MCP']) {
    it(`${via}: edges into the file, out of it and to a row derived from it are at the new path, and none is at the old`, async () => {
      await acts.seed('docs/a.md');
      await acts.door.coll(S, 'files').insertOne(derived('docs/a.md#chunk0', 'docs/a.md'));
      const old = [
        await edges.put({ from: 'e1', to: 'docs/a.md', toKind: 'file', description: 'why it is cited', tags: ['kept'] }),
        await edges.put({ from: 'e2', to: 'docs/a.md', toKind: 'file' }),
        await edges.put({ from: 'docs/a.md', fromKind: 'file', to: 'e3' }),
        await edges.put({ from: 'e1', to: 'docs/a.md#chunk0', toKind: 'file' }),
      ];
      const other = await edges.put({ from: 'e1', to: 'docs/a.md.bak', toKind: 'file' });
      // The same text as the path, naming an entity: not the file.
      const entity = await edges.put({ from: 'e9', to: 'docs/a.md' });

      moved(await acts.move(via, 'docs/a.md', 'archive/b.md'));

      assert.deepEqual(await edges.all(), [
        'archive/b.md -> e3', 'e1 -> archive/b.md', 'e1 -> archive/b.md#chunk0', 'e1 -> docs/a.md.bak', 'e2 -> archive/b.md', 'e9 -> docs/a.md',
      ]);
      assert.deepEqual(await edges.stored([other._id, entity._id]), [other._id, entity._id].sort(), 'an edge that does not name the file was touched');
      const now = await acts.door.coll(S, 'edges').findOne({ _id: edges.idOf({ from: 'e1', to: 'archive/b.md', toKind: 'file' }) });
      assert.ok(now, 'the moved edge is not stored under the id its new ends derive');
      assert.deepEqual([now.description, now.tags, now.createdAt], ['why it is cited', ['kept'], T0], 'the move lost what the edge says');
      assert.deepEqual(await edges.tombstoned(), old.map(e => e._id).sort(), 'peers are not told that the old ids are gone');
      await isFinished('docs/a.md', 'archive/b.md');
    });
  }

  it('a folder: every edge under it moves, one between two of its files and one from a file to itself included; its neighbours stay', async () => {
    for (const p of ['dir/a.txt', 'dir/sub/b.txt', 'dir2/c.txt']) await acts.seed(p);
    await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/sub/b.txt', toKind: 'file' });
    await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/a.txt', toKind: 'file' });
    await edges.put({ from: 'e1', to: 'dir/sub/b.txt', toKind: 'file' });
    await edges.put({ from: 'e1', to: 'dir2/c.txt', toKind: 'file' });

    moved(await acts.move('REST', 'dir', 'new'));

    assert.deepEqual(await edges.all(), ['e1 -> dir2/c.txt', 'e1 -> new/sub/b.txt', 'new/a.txt -> new/a.txt', 'new/a.txt -> new/sub/b.txt']);
  });

  it('a file whose own name holds a # is another file: its edges stay when the file before the # moves', async () => {
    for (const p of ['h/a', 'h/a#b.txt']) await acts.seed(p);
    await edges.put({ from: 'e1', to: 'h/a', toKind: 'file' });
    await edges.put({ from: 'e1', to: 'h/a#b.txt', toKind: 'file' });
    // A passage of that other file begins with the moved path and a # as well.
    await edges.put({ from: 'e1', to: 'h/a#b.txt#chunk0', toKind: 'file' });

    moved(await acts.move('REST', 'h/a', 'h/z'));

    assert.deepEqual(await edges.all(), ['e1 -> h/a#b.txt', 'e1 -> h/a#b.txt#chunk0', 'e1 -> h/z']);
    await isFinished('h/a', 'h/z');
  });

  it('a file that moves to its own name and a # is moved once: its passages are not read as the old path\'s again', async () => {
    await acts.seed('a');
    await acts.door.coll(S, 'files').insertOne(derived('a#chunk0', 'a'));
    await edges.put({ from: 'e1', to: 'a', toKind: 'file' });
    await edges.put({ from: 'e1', to: 'a#chunk0', toKind: 'file' });

    moved(await acts.move('REST', 'a', 'a#b'));

    assert.deepEqual(await edges.all(), ['e1 -> a#b', 'e1 -> a#b#chunk0']);
    await isFinished('a', 'a#b');
  });

  it('an id that an edge changed in place still holds keeps no move from finishing: the edge that would take it is changed in place too', async () => {
    await acts.seed('c.txt');
    const idAt = (from, to) => edges.idOf({ from, to, toKind: 'file' });
    // A peer's edge that once said e2 -> a.txt followed its file to z.txt under the id it had.
    const elsewhere = await edges.put({ _id: idAt('e2', 'a.txt'), from: 'e2', to: 'z.txt', toKind: 'file', who: 'peer' });
    // This one's new id is held by that edge, and its own id is the one the next edge would take.
    const second = await edges.put({ _id: idAt('e1', 'a.txt'), from: 'e2', to: 'c.txt', toKind: 'file' });
    const first = await edges.put({ from: 'e1', to: 'c.txt', toKind: 'file' });
    const free = await edges.put({ from: 'e3', to: 'c.txt', toKind: 'file' });

    moved(await acts.move('REST', 'c.txt', 'a.txt'));

    assert.deepEqual(await edges.all(), ['e1 -> a.txt', 'e2 -> a.txt', 'e2 -> z.txt', 'e3 -> a.txt']);
    assert.deepEqual(await edges.stored([elsewhere, second, first].map(e => e._id)), [elsewhere, second, first].map(e => e._id).sort());
    assert.deepEqual(await edges.tombstoned(), [free._id], 'an edge that kept its id got a tombstone, or one that took a new id got none');
    await isFinished('c.txt', 'a.txt');
  });

  it('a new label is still refused where its id is held that way: only a move of the ends gives way', async () => {
    await edges.put({ _id: edges.idOf({ from: 'e1', to: 'a.txt', toKind: 'file', label: 'quotes' }), from: 'e1', to: 'z.txt', toKind: 'file', label: 'quotes', who: 'peer' });
    const edge = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    await assert.rejects(() => updateEdgeById(S, edge._id, { label: 'quotes' }), { name: 'EdgeIdentityTaken' });
    assert.equal((await acts.door.coll(S, 'edges').findOne({ _id: edge._id })).label, 'cites');
  });

  it('the new path already holds the same edge: one stays', async () => {
    await acts.seed('a.txt');
    const old = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    const held = await edges.put({ from: 'e1', to: 'b.txt', toKind: 'file' });
    // A job that failed for good is claimed by nobody, so nobody but the move finds that its edge is gone.
    await embedJobFor(old, { status: 'failed' });
    const hooks = await acts.webhooks();
    try {
      moved(await acts.move('REST', 'a.txt', 'b.txt'));
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted').map(e => e.entry?._id), [old._id], 'the edge that went is not announced');
    } finally { await hooks.close(); }

    assert.deepEqual(await embedJobs(), [], 'the embed job of the edge that went outlives it');
    assert.deepEqual(await edges.all(), ['e1 -> b.txt']);
    assert.deepEqual(await edges.stored([held._id]), [held._id]);
    assert.deepEqual(await edges.tombstoned(), [old._id]);
  });

  it('the embed work follows an edge to the id it has when the move is done, one between two moved files included', async () => {
    for (const p of ['dir/a.txt', 'dir/b.txt']) await acts.seed(p);
    const between = await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/b.txt', toKind: 'file' });
    const into = await edges.put({ from: 'e1', to: 'dir/b.txt', toKind: 'file' });
    for (const e of [between, into]) await embedJobFor(e, { status: 'failed' });

    moved(await acts.move('REST', 'dir', 'new'));

    const now = [edges.idOf({ from: 'new/a.txt', fromKind: 'file', to: 'new/b.txt', toKind: 'file' }), edges.idOf({ from: 'e1', to: 'new/b.txt', toKind: 'file' })];
    assert.deepEqual(await embedJobs(), now.sort());
  });

  /** The fault for the one commit of a move of `dir` that carries its edges: the first transaction in which no edge names a file under `dir` any more. */
  const atTheEdgesCommit = (lands, meanwhile) => loseNextCommitReply(acts.door.mongo, {
    lands, meanwhile, when: async (session) => await acts.door.coll(S, 'edges').countDocuments({ $or: [{ from: /^dir\// }, { to: /^dir\// }] }, { session }) === 0,
  });

  it('the edges\' commit landed and its answer was lost: the move is done, the embed work follows and the edge that went is announced', async () => {
    for (const p of ['dir/a.txt', 'dir/b.txt']) await acts.seed(p);
    const between = await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/b.txt', toKind: 'file' });
    const into = await edges.put({ from: 'e1', to: 'dir/b.txt', toKind: 'file' });
    // The new path already holds this one.
    const twin = await edges.put({ from: 'e2', to: 'dir/b.txt', toKind: 'file' });
    await edges.put({ from: 'e2', to: 'new/b.txt', toKind: 'file' });
    for (const e of [between, into, twin]) await embedJobFor(e, { status: 'failed' });
    const hooks = await acts.webhooks();
    const lost = await atTheEdgesCommit(true);
    try {
      moved(await acts.move('REST', 'dir', 'new'));
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted').map(e => e.entry?._id), [twin._id], 'the edge that went is not announced');
    } finally { lost.restore(); await hooks.close(); }
    assert.ok(lost.fired(), 'fixture: no commit of edges was made, so no reply was lost');

    const now = [edges.idOf({ from: 'new/a.txt', fromKind: 'file', to: 'new/b.txt', toKind: 'file' }), edges.idOf({ from: 'e1', to: 'new/b.txt', toKind: 'file' })];
    assert.deepEqual(await embedJobs(), now.sort(), 'an edge is queued by nobody under its new id, or a job outlives the id it names');
    await isFinished('dir', 'new');
  });

  it('the only edge went as a duplicate, the commit landed and its answer was lost: the move is done and the edge is announced', async () => {
    await acts.seed('dir/b.txt');
    const twin = await edges.put({ from: 'e2', to: 'dir/b.txt', toKind: 'file' });
    await edges.put({ from: 'e2', to: 'new/b.txt', toKind: 'file' });
    await embedJobFor(twin, { status: 'failed' });
    const hooks = await acts.webhooks();
    const lost = await atTheEdgesCommit(true);
    try {
      moved(await acts.move('REST', 'dir', 'new'));
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted').map(e => e.entry?._id), [twin._id], 'the edge that went is not announced');
    } finally { lost.restore(); await hooks.close(); }
    assert.ok(lost.fired(), 'fixture: no commit of edges was made, so no reply was lost');
    assert.deepEqual(await embedJobs(), [], 'the job of an edge that went outlives it');
    await isFinished('dir', 'new');
  });

  it('the write of the edges counts as open until its commit has ended, so a wipe of the space waits for it', async () => {
    const { spaceTransfersRunning } = await import('../../server/dist/sync/space-transfer-fence.js');
    await acts.seed('dir/a.txt');
    await edges.put({ from: 'e1', to: 'dir/a.txt', toKind: 'file' });
    let open;
    const lost = await atTheEdgesCommit(true, async () => { open = spaceTransfersRunning(S); });
    try { moved(await acts.move('REST', 'dir', 'new')); } finally { lost.restore(); }
    assert.ok(lost.fired(), 'fixture: no commit of edges was made');
    assert.ok(open > 0, 'nothing of the move counted as open at the commit of its edges: a wipe that waits for open writes would not wait for it, and the edges would land in a space it had emptied');
    assert.equal(spaceTransfersRunning(S), 0, 'the finished move still counts as open');
  });

  it('the edges\' commit failed and did not land: the move is answered as owed, and the retry finishes it', async () => {
    for (const p of ['dir/a.txt', 'dir/b.txt']) await acts.seed(p);
    // Alone: it is re-keyed once per end, so the second re-key names an id that nobody ever stored, and that says nothing about the commit.
    const old = [(await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/b.txt', toKind: 'file' }))._id];
    const lost = await atTheEdgesCommit(false);
    let a;
    try { a = await acts.move('REST', 'dir', 'new'); } finally { lost.restore(); }
    assert.ok(lost.fired(), 'fixture: no commit of edges was made');
    assert.ok(acts.failed(a), 'a move whose edges are still at the old path was answered as done');
    assert.deepEqual(await edges.stored(old), old, 'fixture: the commit landed');
    assert.equal(await markers.moveIsOwed(S, 'dir', 'new'), true);

    assert.equal((await housekeeping()).finished, 1);
    assert.deepEqual(await edges.stored(old), []);
    await isFinished('dir', 'new');
  });

  it('the edges\' commit did not land, and the first edge it took was deleted meanwhile: owed all the same, and nothing is announced', async () => {
    for (const p of ['dir/a.txt', 'dir/b.txt']) await acts.seed(p);
    const first = await edges.put({ from: 'e1', to: 'dir/a.txt', toKind: 'file' });
    const twin = await edges.put({ from: 'e2', to: 'dir/b.txt', toKind: 'file' });
    await edges.put({ from: 'e2', to: 'new/b.txt', toKind: 'file' });
    const hooks = await acts.webhooks();
    const lost = await atTheEdgesCommit(false, async () => { await acts.door.coll(S, 'edges').deleteOne({ _id: first._id }); });
    try {
      const a = await acts.move('REST', 'dir', 'new');
      assert.ok(lost.fired(), 'fixture: no commit of edges was made');
      assert.ok(acts.failed(a), 'a slice that stored nothing was read as stored, because another writer had removed an edge of it');
      assert.deepEqual(await edges.stored([twin._id]), [twin._id], 'fixture: the commit landed');
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted'), [], 'an edge that is still stored was announced as deleted');
    } finally { lost.restore(); await hooks.close(); }
  });

  it('the edges\' commit landed, and a peer\'s version of an edge came back under its old id meanwhile: the move goes on, and every edge is queued', async () => {
    for (const p of ['dir/a.txt', 'dir/b.txt']) await acts.seed(p);
    const back = { from: 'e1', to: 'dir/a.txt', toKind: 'file' };
    await edges.put(back);
    await edges.put({ from: 'e2', to: 'dir/b.txt', toKind: 'file' });
    const lost = await atTheEdgesCommit(true, async () => { await edges.put({ ...back, who: 'peer' }); });
    try { moved(await acts.move('REST', 'dir', 'new')); } finally { lost.restore(); }
    assert.ok(lost.fired(), 'fixture: no commit of edges was made, so no reply was lost');
    const now = [edges.idOf({ from: 'e1', to: 'new/a.txt', toKind: 'file' }), edges.idOf({ from: 'e2', to: 'new/b.txt', toKind: 'file' })];
    assert.deepEqual(await embedJobs(), now.sort(), 'an edge is queued by nobody under its new id');
    await isFinished('dir', 'new');
  });

  it('an unresolved version that ends elsewhere follows its subject and keeps its own ends', async () => {
    await acts.seed('a.txt');
    const version = (subject, to, description) => seedFork(acts.door, S, 'edge', subject._id, subject.seq,
      { from: subject.from, to, label: 'cites', fromKind: undefined, toKind: 'file', description });
    // One edge whose only version ends elsewhere, and one with a version at each place.
    const alone = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    await version(alone, 'else.txt', 'a peer moved the file');
    const both = await edges.put({ from: 'e2', to: 'a.txt', toKind: 'file' });
    await version(both, 'a.txt', 'a version');
    await version(both, 'else.txt', 'a version');

    moved(await acts.move('REST', 'a.txt', 'b.txt'));

    assert.deepEqual(await edges.all(), ['e1 -> b.txt', 'e1 -> else.txt (fork)', 'e2 -> b.txt', 'e2 -> b.txt (fork)', 'e2 -> else.txt (fork)']);
    const rows = await acts.door.coll(S, 'edges').find({}).toArray();
    for (const f of rows.filter(e => e.forkOf)) assert.equal(rows.find(e => e._id === f.forkOf)?.from, f.from, `the version ${f.from} -> ${f.to} names a subject that is gone`);
  });

  it('an edge that takes the id another one is leaving is embedded there, whichever of the two landed first', async () => {
    await acts.seed('c.txt');
    const idAt = (from) => edges.idOf({ from, to: 'a.txt', toKind: 'file' });
    const rows = [];
    // The leaving edge of each pair is stored under the id the taking one derives at the new path.
    for (const [taking, leaving, takingFirst] of [['e1', 'e2', true], ['e3', 'e4', false]]) {
      const puts = [
        () => edges.put({ from: taking, to: 'c.txt', toKind: 'file' }),
        () => edges.put({ _id: idAt(taking), from: leaving, to: 'c.txt', toKind: 'file' }),
      ];
      for (const put of takingFirst ? puts : puts.reverse()) rows.push(await put());
    }
    for (const e of rows) await embedJobFor(e, { status: 'failed' });

    moved(await acts.move('REST', 'c.txt', 'a.txt'));

    assert.deepEqual(await edges.all(), ['e1 -> a.txt', 'e2 -> a.txt', 'e3 -> a.txt', 'e4 -> a.txt']);
    const jobs = await acts.door.coll(S, 'embed_jobs').find({ recordType: 'edge' }).toArray();
    assert.deepEqual(jobs.map(j => j.recordId).sort(), ['e1', 'e2', 'e3', 'e4'].map(idAt).sort());
    assert.deepEqual(jobs.filter(j => j.status === 'failed'), [], 'an edge is left with the failed job of the edge that had its id before');
  });

  it('the unresolved versions of an edge that takes the id another one is leaving are its own, whatever the other\'s say', async () => {
    await acts.seed('c.txt');
    const idAt = (from) => edges.idOf({ from, to: 'a.txt', toKind: 'file' });
    const taking = await edges.put({ from: 'e1', to: 'c.txt', toKind: 'file' });
    const leaving = await edges.put({ _id: idAt('e1'), from: 'e2', to: 'c.txt', toKind: 'file' });
    // Both versions say the same thing, so one counted as held by the other's subject would be dropped.
    for (const s of [taking, leaving]) {
      await seedFork(acts.door, S, 'edge', s._id, s.seq, { from: 'e2', to: 'else.txt', label: 'cites', fromKind: undefined, toKind: 'file', description: 'the same version' });
    }

    moved(await acts.move('REST', 'c.txt', 'a.txt'));

    const versions = (await acts.door.coll(S, 'edges').find({}).toArray()).filter(e => e.forkOf);
    assert.deepEqual(versions.map(e => e.forkOf).sort(), [idAt('e1'), idAt('e2')].sort());
  });

  /*
   * A move can find its relationship at the new path already, and then one edge goes and the other holds it. The holder can be stored in another
   * form than the one that goes: the other way round (a symmetric label), under the inverse name, or beside another period of the same relationship.
   * `gone` is at the old path and has the versions, `holder` is what must have them after the move, `beside` is an edge it must not be taken for.
   */
  const FILE_FIRST = { from: 'a.txt', fromKind: 'file', to: 'e1' };
  const FILE_LAST = { from: 'e1', to: 'b.txt', toKind: 'file' };
  const IN_2020 = { validFrom: '2020-01-01T00:00:00.000Z' };
  const IN_2021 = { validFrom: '2021-01-01T00:00:00.000Z' };
  for (const { form, gone, holder, beside } of [
    { form: 'the other way round', gone: { ...FILE_FIRST, label: 'relatedTo' }, holder: { ...FILE_LAST, label: 'relatedTo' } },
    { form: 'under the inverse name', gone: { ...FILE_FIRST, label: 'owns' }, holder: { ...FILE_LAST, label: 'ownedBy' } },
    { form: 'under the declared name', gone: { ...FILE_FIRST, label: 'ownedBy' }, holder: { ...FILE_LAST, label: 'owns' } },
    { form: 'beside another period of it', gone: { ...FILE_FIRST, ...IN_2021 }, holder: { from: 'b.txt', fromKind: 'file', to: 'e1', ...IN_2021 }, beside: { from: 'b.txt', fromKind: 'file', to: 'e1' } },
    // Both name the old path: which of the two holds the relationship is decided while they are moved.
    { form: 'the other way round, at the old path too', gone: { ...FILE_FIRST, label: 'relatedTo' }, holder: { from: 'e1', to: 'a.txt', toKind: 'file', label: 'relatedTo' } },
  ]) {
    it(`the unresolved versions of an edge that goes belong to the one that holds the relationship, stored ${form}, and can be kept there`, async () => {
      const meta = space.meta;
      space.meta = { ...meta, typeSchemas: { edge: { relatedTo: { symmetric: true }, owns: { inverseOf: 'ownedBy' } } } };
      try {
        await acts.seed('a.txt');
        const other = beside && await edges.put(beside);
        const left = await edges.put(gone);
        const right = await edges.put(holder);
        await versionOf(left, 'the other version');
        // Whichever of the two goes, its versions follow.
        await versionOf(right, 'a version of the holder');
        // One that ends elsewhere, or under a label or for a period of its own, says another thing than its subject: it follows and still says it.
        await versionOf(left, 'elsewhere', { from: 'else.txt' });
        await versionOf(left, 'another label', { label: 'mentions' });
        await versionOf(left, 'another period', IN_2020);

        moved(await acts.move('REST', 'a.txt', 'b.txt'));

        const rows = await acts.door.coll(S, 'edges').find({}).toArray();
        const subjects = rows.filter(e => !e.forkOf && e._id !== other?._id);
        assert.equal(subjects.length, 1, `the relationship is stored ${subjects.length} times`);
        const versions = rows.filter(e => e.forkOf);
        assert.deepEqual(versions.map(e => e.forkOf), Array(5).fill(subjects[0]._id), 'a version is lost, or does not name the edge that holds its relationship');
        const says = (description) => identityOf(versions.find(e => e.description === description));
        assert.deepEqual(says('elsewhere'), { ...identityOf(left), from: 'else.txt' }, 'the version that ends elsewhere does not say what it said');
        assert.deepEqual(says('another label'), { ...identityOf(left), from: 'b.txt', label: 'mentions' }, 'the version under a label of its own does not say what it said');
        assert.deepEqual(says('another period'), { ...identityOf(left), from: 'b.txt', ...IN_2020 }, 'the version for a period of its own does not say what it said');

        const kept = versions.find(e => e.description === 'the other version');
        const { resolveFork } = await import('../../server/dist/brain/forks.js');
        await resolveFork(S, { kind: 'edge', forkId: kept._id, keep: 'fork', ifMatchSeq: kept.seq, ifMatchParentSeq: subjects[0].seq });
        const now = await acts.door.coll(S, 'edges').findOne({ _id: subjects[0]._id });
        assert.equal(now.description, 'the other version');
      } finally { space.meta = meta; }
    });
  }

  // A version that says the relationship in another form than its subject did, or whose new subject is stored in a form no door here writes: a peer
  // sends either. What counts is the form of the edge the version goes to.
  for (const { what, label, holder, version } of [
    { what: 'said it the way the holder does already', label: 'relatedTo', holder: FILE_LAST, version: { from: 'e1', to: 'a.txt', fromKind: undefined, toKind: 'file' } },
    { what: 'goes to an edge that spells the kind of an entity end', label: 'cites', holder: { from: 'b.txt', fromKind: 'file', to: 'e1' }, version: {}, spelled: true },
    { what: 'spells the kind of an entity end itself', label: 'cites', holder: { from: 'b.txt', fromKind: 'file', to: 'e1' }, version: { toKind: 'entity' } },
  ].map(c => ({ ...c, holder: { ...c.holder, label: c.label, ...(c.spelled ? { spelled: true } : {}) } }))) {
    it(`a version that ${what} has the form of the edge it goes to`, async () => {
      const meta = space.meta;
      space.meta = { ...meta, typeSchemas: { edge: { relatedTo: { symmetric: true } } } };
      try {
        await acts.seed('a.txt');
        const gone = await edges.put({ ...FILE_FIRST, label });
        const { spelled, ...row } = holder;
        const stays = await edges.put(row);
        if (spelled) await acts.door.coll(S, 'edges').updateOne({ _id: stays._id }, { $set: { toKind: 'entity' } });
        await versionOf(gone, 'the other version', version);

        moved(await acts.move('REST', 'a.txt', 'b.txt'));

        const rows = await acts.door.coll(S, 'edges').find({}).toArray();
        const subject = rows.find(e => !e.forkOf);
        assert.equal(rows.length, 2);
        assert.equal(subject._id, stays._id);
        assert.deepEqual(identityOf(rows.find(e => e.forkOf === stays._id)), identityOf(subject), 'the version cannot be kept: it has another form than its subject');
      } finally { space.meta = meta; }
    });
  }

  it('the embed work of an unresolved version follows it to the id it has when the move is done, and goes with one that is held already', async () => {
    await acts.seed('dir/a.txt');
    await acts.seed('dir/b.txt');
    // Both ends move, so the version takes an id between two that nobody sees.
    const between = await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/b.txt', toKind: 'file' });
    const gone = await edges.put({ from: 'e1', to: 'dir/a.txt', toKind: 'file' });
    const holder = await edges.put({ from: 'e1', to: 'new/a.txt', toKind: 'file' });
    const versions = [await versionOf(between, 'a version'), await versionOf(gone, 'said twice'), await versionOf(holder, 'said twice')];
    for (const v of versions.slice(0, 2)) await embedJobFor(v, { status: 'failed' });

    moved(await acts.move('REST', 'dir', 'new'));

    const rows = await acts.door.coll(S, 'edges').find({}).toArray();
    const now = rows.filter(e => e.forkOf && e._id !== versions[2]._id).map(e => e._id);
    assert.equal(now.length, 1, 'fixture: one version moved, and one was held already');
    const relinked = edges.idOf({ from: 'new/a.txt', fromKind: 'file', to: 'new/b.txt', toKind: 'file' });
    assert.deepEqual(await embedJobs(), [relinked, ...now].sort());
  });

  it('a move whose versions together pass the limit of one edge stays owed, loses none, and is finished once enough are resolved', async () => {
    const { resolveFork } = await import('../../server/dist/brain/forks.js');
    const { MAX_FORKS_PER_RECORD } = await import('../../server/dist/sync/upsert-plan.js');
    await acts.seed('a.txt');
    const gone = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    const holder = await edges.put({ from: 'e1', to: 'b.txt', toKind: 'file' });
    const OF_THE_HOLDER = 2;
    for (let n = 0; n < OF_THE_HOLDER; n++) await versionOf(holder, `version ${n} of the holder`);
    for (let n = 0; n < MAX_FORKS_PER_RECORD; n++) await versionOf(gone, `version ${n}`);
    const versions = async () => (await acts.door.coll(S, 'edges').find({ forkOf: { $exists: true } }).toArray());

    const a = await acts.move('REST', 'a.txt', 'b.txt');

    assert.equal((a.body ?? a.sc).code, 'move_still_owed', body(a));
    assert.equal((await versions()).length, OF_THE_HOLDER + MAX_FORKS_PER_RECORD, 'a version is lost');
    assert.ok(await acts.door.coll(S, 'edges').findOne({ _id: gone._id }), 'the edge went, though its versions have no place');

    for (const v of (await versions()).filter(e => e.forkOf === gone._id).slice(0, OF_THE_HOLDER)) {
      await resolveFork(S, { kind: 'edge', forkId: v._id, keep: 'parent', ifMatchSeq: v.seq, ifMatchParentSeq: (await acts.door.coll(S, 'edges').findOne({ _id: gone._id })).seq });
    }
    assert.equal((await housekeeping()).finished, 1, 'housekeeping did not finish the move');
    assert.deepEqual((await versions()).map(v => v.forkOf), Array(MAX_FORKS_PER_RECORD).fill(holder._id));
    await isFinished('a.txt', 'b.txt');
  });

  it('an edge that takes the id of a duplicate is embedded there, and the duplicate is the one announced', async () => {
    await acts.seed('c.txt');
    const idAt = (from) => edges.idOf({ from, to: 'a.txt', toKind: 'file' });
    await edges.put({ from: 'e2', to: 'a.txt', toKind: 'file' });
    const duplicate = await edges.put({ _id: idAt('e1'), from: 'e2', to: 'c.txt', toKind: 'file' });
    await edges.put({ from: 'e1', to: 'c.txt', toKind: 'file' });
    const hooks = await acts.webhooks();
    try {
      moved(await acts.move('REST', 'c.txt', 'a.txt'));
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted').map(e => e.entry?._id), [duplicate._id]);
    } finally { await hooks.close(); }
    assert.deepEqual(await edges.all(), ['e1 -> a.txt', 'e2 -> a.txt']);
    assert.deepEqual(await embedJobs(), [idAt('e1')]);
  });

  it('an edge that is changed in place is embedded again: its text names the file', async () => {
    await acts.seed('a.txt');
    const theirs = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file', who: 'peer' });
    moved(await acts.move('REST', 'a.txt', 'b.txt'));
    assert.deepEqual(await edges.all(), ['e1 -> b.txt']);
    assert.deepEqual(await embedJobs(), [theirs._id]);
  });

  it('a file whose bytes come back at the old path while its move runs keeps the edges that name it there', async () => {
    await acts.seed('a.txt');
    await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    // Uploaded once the records have been carried, and before the edges are.
    const proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const original = proto.insertMany;
    let uploaded = false;
    proto.insertMany = async function uploading(...args) {
      const answer = await original.apply(this, args);
      if (this.collectionName === `${S}_files` && !(args[0] ?? []).every(isFeedMarkerRow)) { uploaded = true; fs.writeFileSync(path.join(acts.root(), 'a.txt'), 'another document'); }
      return answer;
    };
    try { await acts.move('REST', 'a.txt', 'b.txt'); } finally { proto.insertMany = original; }
    assert.ok(uploaded, 'fixture: the move carried no record');
    assert.deepEqual(await edges.all(), ['e1 -> a.txt']);
  });

  // The same while the edges are going, whatever moment of it: the new file keeps the edge it is given, and every edge that had not gone yet.
  for (const [when, method, runsAgain, gone] of [
    ['between two transactions of edges', 'insertMany', false, 1],
    ['once a transaction of edges has begun and before it reads them', 'find', false, 1],
    ['while a transaction of edges runs that has to run again', 'find', true, 0],
  ]) {
    it(`a file uploaded at the old path ${when} keeps the edge it is given`, async () => {
      edgesATransaction(1);
      await acts.seed('a.txt');
      const old = [];
      for (const n of [1, 2, 3]) old.push(await edges.put({ from: `e${n}`, to: 'a.txt', toKind: 'file' }));
      let uploaded = false;
      const upload = async () => {
        uploaded = true;
        fs.writeFileSync(path.join(acts.root(), 'a.txt'), 'another document');
        await edges.put({ from: 'e9', to: 'a.txt', toKind: 'file' });
        // A write to the edge that the open transaction is about to take: the store ends the transaction, and it runs from its start.
        if (runsAgain) await acts.door.coll(S, 'edges').updateMany({ _id: { $in: old.map(e => e._id) } }, { $set: { weight: 1 } });
      };
      const proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
      const original = proto[method];
      const isTheMoves = (coll, args) => !uploaded && coll.collectionName === `${S}_edges` && args[1]?.session !== undefined;
      proto[method] = method === 'insertMany'
        ? async function uploading(...args) {
          const answer = await original.apply(this, args);
          if (isTheMoves(this, args)) await upload();
          return answer;
        }
        : function uploading(...args) {
          const cursor = original.apply(this, args);
          if (!isTheMoves(this, args)) return cursor;
          const read = cursor.toArray.bind(cursor);
          cursor.toArray = async () => { await upload(); return await read(); };
          return cursor;
        };
      try { await acts.move('REST', 'a.txt', 'b.txt'); } finally { proto[method] = original; }
      assert.ok(uploaded, 'fixture: no transaction of the move read or wrote an edge');

      const now = await edges.all();
      assert.ok(now.includes('e9 -> a.txt'), `the edge of the new file followed the old one: ${now.join(', ')}`);
      assert.equal(now.filter(e => e.endsWith('-> b.txt')).length, gone, `the edges that went are not the ones taken before the upload: ${now.join(', ')}`);
      assert.equal(now.length, 4, 'an edge is at both paths, or at neither');
    });
  }

  it('someone who keeps writing edges to the old path cannot keep the move running: it stops, is owed, and a retry finishes it', async () => {
    await acts.seed('a.txt');
    await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });
    const proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const original = proto.insertMany;
    let written = 0;
    proto.insertMany = async function writing(...args) {
      const answer = await original.apply(this, args);
      // A bound of its own, so that a move with none ends in a failure and not in a hang.
      if (this.collectionName === `${S}_edges` && written < 50) await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file', label: `again-${++written}` });
      return answer;
    };
    let a;
    try { a = await acts.move('REST', 'a.txt', 'b.txt'); } finally { proto.insertMany = original; }
    assert.ok(written > 0 && written < 50, `the move went on for ${written} edges`);
    assert.equal(acts.statusOf(a), 503, body(a));
    assert.equal(await markers.moveIsOwed(S, 'a.txt', 'b.txt'), true);

    moved(await acts.move('REST', 'a.txt', 'b.txt'));
    assert.equal((await edges.all()).filter(e => e.endsWith('a.txt')).length, 0, 'an edge is still at the old path');
    await isFinished('a.txt', 'b.txt');
  });

  it('an edge another instance wrote follows in place: its id stays, and no tombstone is written for it', async () => {
    await acts.seed('a.txt');
    const theirs = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file', who: 'peer' });

    moved(await acts.move('REST', 'a.txt', 'b.txt'));

    const now = await acts.door.coll(S, 'edges').findOne({ _id: theirs._id });
    assert.equal(now?.to, 'b.txt', 'the peer\'s edge does not name the file at its new path under its own id');
    assert.ok(now.seq > theirs.seq, 'the change carries no higher version, so no peer takes it');
    assert.deepEqual(await edges.tombstoned(), []);
    await isFinished('a.txt', 'b.txt');
  });

  it('a strict functional label still refuses a second edge from the file after the move', async () => {
    const meta = space.meta;
    space.meta = { ...meta, validationMode: 'strict', strictLinkage: false, typeSchemas: { edge: { filed_under: { functional: true } } } };
    try {
      await acts.seed('a.txt');
      await edges.put({ from: 'a.txt', fromKind: 'file', to: 'e1', label: 'filed_under' });
      moved(await acts.move('REST', 'a.txt', 'b.txt'));
      assert.deepEqual(await edges.all(), ['b.txt -> e1']);
      const { EdgeSchemaViolation } = await import('../../server/dist/brain/edges.js');
      await assert.rejects(() => upsertEdge(S, 'b.txt', 'e2', 'filed_under', undefined, undefined, undefined, undefined, undefined, undefined, undefined, { fromKind: 'file' }),
        EdgeSchemaViolation);
      assert.deepEqual(await edges.all(), ['b.txt -> e1']);
    } finally { space.meta = meta; }
  });

  for (const finisher of ['housekeeping', 'a retry of the same move']) {
    it(`stopped between the records and the edges, the move is owed and ${finisher} finishes it`, async () => {
      await acts.seed('a.txt');
      await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file' });

      await stopAtEdges('a.txt', 'b.txt', 1);
      assert.ok(await acts.door.coll(S, 'files').findOne({ _id: 'b.txt' }), 'the records did not move before the edges');
      assert.deepEqual(await edges.all(), ['e1 -> a.txt'], 'the stopped transaction wrote something');

      if (finisher === 'housekeeping') assert.equal((await housekeeping()).finished, 1, 'housekeeping did not finish the move');
      else moved(await acts.move('REST', 'a.txt', 'b.txt'));

      assert.deepEqual(await edges.all(), ['e1 -> b.txt']);
      assert.equal(await markers.moveMarkerOf(S, 'a.txt', 'b.txt'), undefined, 'a finished move kept its marker');
    });
  }

  it('more edges than one transaction takes: a stop between two leaves each edge at exactly one path, a fork with its subject, and the rest is finished', async () => {
    // Two edges a transaction: five edges, three transactions, the second one fails.
    edgesATransaction(2);
    await acts.seed('a.txt');
    const rows = [];
    for (const n of [1, 2, 3, 4, 5]) rows.push(await edges.put({ from: `e${n}`, to: 'a.txt', toKind: 'file' }));
    // One fork per subject, so that whichever edges a transaction takes, some fork's subject is in a later one.
    for (const r of rows) await seedFork(acts.door, S, 'edge', r._id, r.seq, { from: r.from, to: r.to, label: r.label, fromKind: undefined, toKind: 'file', description: `another version of ${r.from}` });
    // And a fork whose subject is stored nowhere.
    await seedFork(acts.door, S, 'edge', 'a-subject-that-is-gone', 5, { from: 'e6', to: 'a.txt', label: 'cites', fromKind: undefined, toKind: 'file', description: 'an orphan' });

    /** Every fork whose subject was stored names a stored subject with its own ends. */
    const forksFollow = async () => {
      const all = await acts.door.coll(S, 'edges').find({}).toArray();
      const byId = new Map(all.map(e => [e._id, e]));
      for (const f of all.filter(e => e.forkOf && e.from !== 'e6')) {
        assert.equal(byId.get(f.forkOf)?.to, f.to, `the fork of ${f.from} does not name its subject, or is at another path than it`);
      }
    };
    // The first transaction inserts twice, its edges and then their forks, so the third insert is the second transaction's first.
    await stopAtEdges('a.txt', 'b.txt', 3);
    const subjects = (await edges.all()).filter(e => !e.endsWith('(fork)'));
    assert.equal(subjects.length, 5, 'an edge is at both paths, or at neither');
    assert.equal(subjects.filter(e => e.endsWith('-> b.txt')).length, 2, 'the first transaction did not take two edges');
    await forksFollow();

    assert.equal((await housekeeping()).finished, 1, 'housekeeping did not finish the move');
    assert.deepEqual((await edges.all()).filter(e => e.includes('a.txt')), [], 'an edge or a fork is still at the old path');
    assert.equal((await edges.all()).length, 11);
    await forksFollow();
  });

  it('whatever the edges, the slice and the stops: every edge is at exactly one path while the move is owed, and at the new one when it is done', async () => {
    const SEEDS = 16;
    let split = 0;   // runs that were stopped with edges at both paths
    for (let seed = 1; seed <= SEEDS; seed++) {
      await acts.reset();
      await edges.reset();
      const next = random(seed);
      const upTo = (n) => 1 + Math.floor(next() * n);
      const say = (what) => `seed ${seed}: ${what}`;
      const [src, dst] = ['a.txt', 'b.txt'];
      await acts.seed(src);
      edgesATransaction(upTo(3));
      // A label of its own names each edge whatever id and ends it has.
      const labels = [];
      const write = async () => {
        const label = `l${labels.length}`;
        labels.push(label);
        const out = next() < 0.4;
        await edges.put({ ...(out ? { from: src, fromKind: 'file', to: 'e1' } : { from: 'e1', to: src, toKind: 'file' }), label, who: next() < 0.3 ? 'peer' : 'self' });
      };
      for (let k = 2 + upTo(6); k > 0; k--) await write();
      /** The path each edge is at, by label; asserts that it is at one. */
      const at = async () => {
        const rows = await acts.door.coll(S, 'edges').find({}).toArray();
        assert.deepEqual(rows.map(r => r.label).sort(), [...labels].sort(), say('an edge is lost, or is stored twice'));
        return rows.map(r => (r.fromKind === 'file' ? r.from : r.to));
      };

      for (let stops = upTo(3); stops > 0; stops--) {
        const fault = failEdgeWrite(acts.door, S, 'insertMany', upTo(3), F.storeGone.single);
        let answer;
        try { answer = await acts.move('REST', src, dst); } finally { fault.restore(); }
        const paths = await at();
        if (fault.fired() === 0) { moved(answer); break; }
        assert.equal(acts.statusOf(answer), 503, say(`a stopped move answered ${body(answer)}`));
        assert.equal(await markers.moveIsOwed(S, src, dst), true, say('a stopped move is not owed'));
        if (paths.includes(src) && paths.includes(dst)) split++;
        // The file is still named by its old path while its move is owed, so an edge can still be written there.
        if (next() < 0.5) await write();
      }
      if (await markers.moveMarkerOf(S, src, dst)) {
        if (next() < 0.5) await housekeeping();
        else moved(await acts.move('REST', src, dst));
      }

      assert.deepEqual([...new Set(await at())], [dst], say('the move is done and an edge is not at the new path'));
      assert.equal(await markers.moveMarkerOf(S, src, dst), undefined, say('the move never finished'));
    }
    assert.ok(split >= SEEDS / 4, `only ${split} of ${SEEDS} runs were stopped between two transactions: the runs do not reach the state the rule is about`);
  });

  it('a move that is given up leaves no edge at the new path', async () => {
    await acts.seed('from.txt');
    await edges.put({ from: 'e1', to: 'from.txt', toKind: 'file' });
    // The records never move: the insert that carries them fails.
    const proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const original = proto.insertMany;
    proto.insertMany = async function refused(...args) {
      if (this.collectionName === `${S}_files` && !(args[0] ?? []).every(isFeedMarkerRow)) throw F.storeGone.single;
      return original.apply(this, args);
    };
    try { assert.equal(acts.statusOf(await acts.move('REST', 'from.txt', 'to.txt')), 503); } finally { proto.insertMany = original; }
    fs.writeFileSync(path.join(acts.root(), 'to.txt'), 'an entirely different and longer file that somebody wrote there afterwards');
    assert.equal(await markers.moveIsOwed(S, 'from.txt', 'to.txt'), false, 'fixture: the move is still owed');
    assert.equal(acts.statusOf(await acts.move('REST', 'from.txt', 'to.txt')), 404);

    assert.deepEqual(await edges.all(), ['e1 -> from.txt']);
  });
});
