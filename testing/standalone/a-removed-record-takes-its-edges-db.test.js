/**
 * Removing a file, a fact or a chrono entry removes the edges this instance wrote that name it (Q-1141).
 *
 * ## What it prevents
 *
 * A delete took the links of the record and no edge. The edge stayed and named nothing, and a file uploaded later at the same path inherited it: a new
 * document was cited for what the old one said.
 *
 * ## The rule
 *
 *  - A local delete of a file (hard or soft, one file or each file of a folder, the source an owed move left) and the sweep of retired paths remove the edges
 *    written here that name the file or a row derived from it, at EITHER end, each with a tombstone and, where someone made the delete, an `edge.deleted`.
 *  - It happens after the bytes and before the row, so a failure leaves the delete owed and tells no peer. A second pass takes an edge written while the row
 *    was still live, and never one written, or written AGAIN, for a file uploaded at the path since.
 *  - A removed fact or chrono entry takes them the same way, whatever removed it, and so does an unresolved version of one. An edge written after the
 *    removal stays: a record can be stored under the same id again.
 *  - An edge another instance wrote stays (ADR 05).
 *
 * Run: node --test testing/standalone/a-removed-record-takes-its-edges-db.test.js
 * (requires a prior `npm run build` in server/, the test MongoDB, and a private IPv4 on the host)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { build } from './_push-door.mjs';
import { driverWriteFailures } from './_write-faults.mjs';
import { FORK_KINDS, initForkFixtures, seedFork } from './_fork-kinds.mjs';
import { edgesOf, failEdgeWrite } from './_file-edges.mjs';
import { isFeedMarkerRow } from './_feed-marker-row.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'edgegone';
const T0 = '2026-09-01T00:00:00.000Z';
const ids = (rows) => rows.map(r => r._id).sort();

let acts, edges, F, config, steps, remover;

const body = (a) => JSON.stringify(a.body ?? a.text);
const done = (a) => assert.ok(!acts.failed(a), `the delete was refused: ${body(a)}`);

/** The edges a delete of `name` (an id of `kind`) owes, and those it must leave: another instance's, and one that names something else by the same words. */
async function edgesNaming(name, kind) {
  const other = kind === 'file' ? 'entity' : 'file';
  return {
    gone: [
      await edges.put({ from: 'e1', to: name, toKind: kind }),
      await edges.put({ from: name, fromKind: kind, to: 'e2' }),
      await edges.put({ from: name, fromKind: kind, to: name, toKind: kind }),
    ],
    kept: [
      await edges.put({ from: 'e3', to: name, toKind: kind, who: 'peer' }),
      await edges.put({ from: 'e1', to: name, toKind: other }),
      await edges.put({ from: 'e1', to: `${name}.bak`, toKind: kind }),
    ],
  };
}

/** Hold that exactly `gone` went, each with a tombstone, and `kept` stayed. */
async function holds({ gone, kept }) {
  assert.deepEqual(await edges.stored(ids([...gone, ...kept])), ids(kept), 'the edges left are not exactly the ones the delete has no right to');
  assert.deepEqual(await edges.tombstoned(), ids(gone), 'peers are not told of exactly the edges that went');
}

describe('a removed record takes the edges written here that name it (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'edgegone', space: S });
    edges = await edgesOf(acts.door, S);
    F = await driverWriteFailures('ythril_harness_edgegone');
    await initForkFixtures();
    config = (await import('../../server/dist/config/loader.js')).getConfig();
    steps = (await import('../../server/dist/files/delete-cascade.js')).setDeleteStepsForTest;
    remover = await import('../../server/dist/files/remove-file-here.js');
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => {
    await acts.reset(); await acts.links.reset(); await edges.reset();
    for (const part of ['facts', 'chrono']) await acts.door.coll(S, part).deleteMany({});
  });
  afterEach(() => { steps(null); config.softDeleteFileMeta = false; });

  for (const via of ['REST', 'TOOL', 'MCP']) {
    for (const soft of [false, true]) {
      it(`${via}, ${soft ? 'the record kept for audit' : 'the record removed'}: a file takes its edges and those of a row derived from it`, async () => {
        config.softDeleteFileMeta = soft;
        await acts.seed('d/a.md');
        await acts.door.coll(S, 'files').insertOne({ _id: 'd/a.md#chunk0', spaceId: S, path: 'd/a.md#chunk0', parentFileId: 'd/a.md', content: 'c', tags: [], createdAt: T0, updatedAt: T0 });
        const own = await edgesNaming('d/a.md', 'file');
        own.gone.push(await edges.put({ from: 'e1', to: 'd/a.md#chunk0', toKind: 'file' }));

        done(await acts.del(via, 'd/a.md'));

        await holds(own);
      });
    }
  }

  it('someone\'s delete announces each edge that went, once', async () => {
    const hooks = await acts.webhooks();
    try {
      await acts.seed('a.md');
      const own = await edgesNaming('a.md', 'file');
      done(await acts.del('MCP', 'a.md'));
      assert.deepEqual(hooks.bus().filter(e => e.event === 'edge.deleted').map(e => e.entry?._id).sort(), ids(own.gone));
    } finally { await hooks.close(); }
  });

  it('a folder takes the edges of every file under it, and none of its neighbour\'s', async () => {
    for (const p of ['dir/a.txt', 'dir/sub/b.txt', 'dir2/c.txt']) await acts.seed(p);
    const a = await edgesNaming('dir/a.txt', 'file');
    const b = await edgesNaming('dir/sub/b.txt', 'file');
    const between = await edges.put({ from: 'dir/a.txt', fromKind: 'file', to: 'dir/sub/b.txt', toKind: 'file' });
    const c = await edges.put({ from: 'e1', to: 'dir2/c.txt', toKind: 'file' });

    done(await acts.rest('DELETE', { path: 'dir' }, { confirm: true }));

    // `dir/a.txt.bak` names a file under the folder too, so the folder's delete owes that edge.
    const under = [a, b].map(x => x.kept[2]);
    await holds({ gone: [...a.gone, ...b.gone, between, ...under], kept: [...a.kept.slice(0, 2), ...b.kept.slice(0, 2), c] });
  });

  it('a file of the folder that is still on disk keeps its edges', async () => {
    assert.equal(typeof remover.removeEdgesOfDeletedFiles, 'function', 'files/remove-file-here.ts has no remover for the edges of deleted files');
    const went = await edges.put({ from: 'e1', to: 'dir/gone.txt', toKind: 'file' });
    const stays = [
      await edges.put({ from: 'e1', to: 'dir/kept.txt', toKind: 'file' }),
      await edges.put({ from: 'e1', to: 'dir/kept.txt#chunk0', toKind: 'file' }),
      await edges.put({ from: 'dir/kept.txt', fromKind: 'file', to: 'e2' }),
    ];
    await remover.removeEdgesOfDeletedFiles(S, 'dir', 'directory', { surviving: ['dir/kept.txt'] });
    await holds({ gone: [went], kept: stays });
  });

  it('an edge written while the row was live goes; one written, or written again, for a file uploaded since stays', async () => {
    await acts.seed('a.txt');
    let late, fresh, again;
    steps({ afterRow: async () => {
      const before = new Date(Date.now() - 60_000).toISOString();
      const since = new Date(Date.now() + 60_000).toISOString();
      late = await edges.put({ from: 'e1', to: 'a.txt', toKind: 'file', at: before });
      fresh = await edges.put({ from: 'e2', to: 'a.txt', toKind: 'file', at: since });
      // An edge that is saved again keeps its createdAt: only updatedAt says that it was written for the new file.
      again = await edges.put({ from: 'e3', to: 'a.txt', toKind: 'file', at: before, updatedAt: since });
    } });
    done(await acts.del('REST', 'a.txt'));
    await holds({ gone: [late], kept: [fresh, again] });
  });

  it('a failure while the edges go leaves the delete owed and tells no peer; the retry finishes it', async () => {
    await acts.seed('a.txt');
    const own = await edgesNaming('a.txt', 'file');
    const fault = failEdgeWrite(acts.door, S, 'deleteMany', 1, F.storeGone.single);
    let a;
    try { a = await acts.del('REST', 'a.txt'); } finally { fault.restore(); }
    assert.equal(fault.fired(), 1, 'the delete removed no edge: it does not take them');
    assert.equal(acts.statusOf(a), 503, `the stopped delete was not answered 503: ${body(a)}`);
    assert.deepEqual(await acts.published(), { served: [], pushed: [] }, 'a peer was told of a delete that is not finished');
    assert.ok(await acts.door.coll(S, 'files').findOne({ _id: 'a.txt', path: 'a.txt' }), 'the row went before the edges, so nothing says the delete is owed');

    done(await acts.del('REST', 'a.txt'));
    await holds(own);
    assert.deepEqual((await acts.published()).served, ['a.txt']);
  });

  it('deleting a file at the destination of an owed move takes the edges still at its source', async () => {
    await acts.seed('from.txt');
    const own = await edgesNaming('from.txt', 'file');
    const proto = Object.getPrototypeOf(acts.door.mongo.col('probe'));
    const original = proto.insertMany;
    proto.insertMany = async function refused(...args) {
      if (this.collectionName === `${S}_files` && !(args[0] ?? []).every(isFeedMarkerRow)) throw F.storeGone.single;
      return original.apply(this, args);
    };
    try { assert.equal(acts.statusOf(await acts.move('REST', 'from.txt', 'to.txt')), 503); } finally { proto.insertMany = original; }

    done(await acts.del('REST', 'to.txt'));

    await holds(own);
  });

  it('the sweep of retired paths takes the edges of the files it removes', async () => {
    const { sweepRetiredLocalPaths } = await import('../../server/dist/files/retired-local-path-sweep.js');
    await acts.seed('retired/old.json');
    const own = await edgesNaming('retired/old.json', 'file');
    // Inside a walk, as housekeeping runs it.
    const { createHousekeepingWalk } = await import('../../server/dist/util/housekeeping-walk.js');
    let swept;
    await createHousekeepingWalk({ storeAnswers: async () => true }).eachSpace('test sweep', [{ id: S }], async () => {
      swept = await sweepRetiredLocalPaths(S, { dir: 'retired', matches: rel => rel === 'retired/old.json', rowed: 'remove', step: 'test sweep', what: 'file(s)', operation: 'file.delete', audit: 'test' });
    });
    assert.equal(swept, 1, 'fixture: the sweep removed nothing');
    await holds(own);
  });

  for (const kind of ['fact', 'chrono']) {
    const { family } = FORK_KINDS[kind];
    const removeOne = async (id) => {
      const m = kind === 'fact' ? (await import('../../server/dist/brain/fact.js')).deleteFact : (await import('../../server/dist/brain/chrono.js')).deleteChrono;
      return m(S, id);
    };

    it(`a deleted ${kind} takes its edges, and those that name an unresolved version of it`, async () => {
      const id = `the-${kind}`;
      await acts.door.coll(S, family).insertOne(build[kind](S, id, 5, { pos: 5, posAtSeq: 5 }));
      const fork = await seedFork(acts.door, S, kind, id, 5, FORK_KINDS[kind].alt);
      const own = await edgesNaming(id, kind);
      own.gone.push(await edges.put({ from: 'e1', to: fork._id, toKind: kind }));
      // The edges go once the removal has committed, and the id can be stored again by then: an edge written since is the new record's.
      const since = new Date(Date.now() + 60_000).toISOString();
      own.kept.push(await edges.put({ from: 'e4', to: id, toKind: kind, at: since }), await edges.put({ from: 'e5', to: id, toKind: kind, at: T0, updatedAt: since }));

      assert.equal(await removeOne(id), true, 'fixture: nothing was deleted');

      await holds(own);
    });

    it(`an expired ${kind} takes its edges in a space with strict linkage, which refuses the same delete at the door`, async () => {
      const space = config.spaces.find(s => s.id === S);
      const meta = space.meta;
      space.meta = { ...meta, strictLinkage: true };
      try {
        const id = `expired-${kind}`;
        await acts.door.coll(S, family).insertOne(build[kind](S, id, 5, { pos: 5, posAtSeq: 5, _expireAt: new Date(Date.now() - 60_000) }));
        const own = await edgesNaming(id, kind);
        const { sweepCollection } = await import('../../server/dist/brain/ttl-sweep.js');
        assert.equal((await sweepCollection(S, family, new Date())).deleted, 1, 'fixture: the expiry sweep removed nothing');
        await holds(own);
      } finally { space.meta = meta; }
    });
  }
});
