/**
 * A peer's conflict copies of one file are one row of the queue, however many arrive (bundle-423, Q-83).
 *
 * ## The rule
 *
 * The writer every byte door records a conflict copy through (`recordFileConflict`, `sync/file-agreement.ts`) keeps ONE record per
 * (space, original path, peer), under the id `fileConflictIdFor(spaceId, originalPath, peerInstanceId)`. A later copy becomes the
 * record's newest copy and the one it replaces moves to the front of `olderCopies`, with its own size and sha256; `copies` is
 * 1 + `olderCopies.length`. So, against a real database and real files:
 *
 * - three copies of one file from one peer are one row with `copies: 3`, on the REST list and the MCP `list_conflicts` alike, and
 *   `get` names the newest copy and the two older ones, newest first; `total` counts the row once;
 * - another peer, or another original path, is another row;
 * - the record's id is the same for the same key, whenever it is written (never a fresh uuid);
 * - writers racing on one key lose no copy: every path written is named by the one record;
 * - past the bound on older copies, an evicted copy whose bytes another kept copy holds is deleted from disk, and one with
 *   distinct bytes stays on disk (it is never deleted unseen);
 * - the boot fold (`foldFileConflicts`) merges the records written before this (uuid ids, no `copies`) into one per key, and a
 *   second run changes nothing, while a legacy record left after a run is folded by the next;
 * - the fold reads a key in pages and finds the record under the key's id wherever it is, so a key with more legacy records than
 *   one page is folded to one row in one run; the conflicts collection has the index the fold reads by;
 * - a copy sent again is named once; a delete of an evicted duplicate that fails never fails the door; an eviction never deletes a
 *   copy the record still names;
 * - `POST /api/conflicts/seed` writes through the same writer: two seeds of one key are one row.
 *
 * ## Seen red
 *
 * On 85adc78d2 every write inserts its own record under a fresh uuid, there is no fold, and the seed route inserts what it is sent.
 *
 * Run: node --test testing/standalone/a-conflict-copy-of-one-file-and-peer-is-one-row-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { fakeRes } from './_vote-round-instance.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'onerow';
const PEER_A = { instanceId: 'onerow-peer-a', label: 'Peer A' };
const PEER_B = { instanceId: 'onerow-peer-b', label: 'Peer B' };
const sha = (s) => createHash('sha256').update(s).digest('hex');

let acts, fa, mc, fold, router, listTool, ADMIN;

/** One route of the conflicts router, through its own last handler, as `rights`. */
async function rest(method, route, { params = {}, query = {}, body = {} } = {}, rights = ADMIN) {
  const layer = router.stack.find(l => l.route?.path === route && l.route.methods[method]);
  assert.ok(layer, `no ${method.toUpperCase()} ${route} on the conflicts router — re-anchor this test`);
  const res = fakeRes();
  await layer.route.stack.at(-1).handle({ method: method.toUpperCase(), params, query, body, headers: {}, ip: '127.0.0.1',
    get: () => undefined, authToken: { id: 't', name: 'test', rights } }, res);
  return res;
}
const contextOf = (tool, args, rights) => ({
  args, callSpace: typeof args['space'] === 'string' ? args['space'] : '', callSpaces: typeof args['space'] === 'string' ? [args['space']] : [],
  name: tool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S], rights,
  viewReads: new Map(), rateKey: 'onerow', actor: { tokenId: 't', tokenLabel: 't' },
});

/** Write a copy's bytes at `p` and record it through the writer, with its size and hash. */
async function copy(p, text, peer = PEER_A, original = 'doc.txt') {
  await acts.files.writeFile(S, p, text);
  await fa.recordFileConflict(S, original, p, peer, { size: Buffer.byteLength(text), sha256: sha(text) });
}
const records = () => acts.door.coll(S, 'conflicts').find({}).toArray();
const onDisk = (p) => fs.existsSync(path.join(acts.rootOf(S), p));
/** Every copy path a record names: its newest and its older ones. */
const pathsOf = (r) => [r.conflictPath, ...(r.olderCopies ?? []).map(o => o.path)];

describe('a conflict copy of one file and peer is one row (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'onerow', space: S });
    fa = await import('../../server/dist/sync/file-agreement.js');
    mc = await import('../../server/dist/sync/metadata-conflict.js');
    fold = await import('../../server/dist/sync/conflict-fold.js');
    ({ conflictsRouter: router } = await import('../../server/dist/api/conflicts.js'));
    ({ list_conflictsTool: listTool } = await import('../../server/dist/mcp/tools/conflicts.js'));
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => {
    await acts.conflicts.reset();
    fs.rmSync(acts.rootOf(S), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(S), { recursive: true });
  });

  it('three copies of one file from one peer are one row with copies 3 on both doors, and get names the newest and the older ones', async () => {
    await acts.files.writeFile(S, 'doc.txt', 'local');
    for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`, `incoming ${n}`);
    const listed = await rest('get', '/', { query: { spaceId: S } });
    const mcp = await listTool.handle(contextOf(listTool, { space: S }, ADMIN));
    const rowOf = (body) => body.conflicts.map(c => ({ originalPath: c.originalPath, conflictPath: c.conflictPath, copies: c.copies }));
    const expected = [{ originalPath: 'doc.txt', conflictPath: 'doc.conflict-3.txt', copies: 3 }];
    assert.deepEqual({ rest: rowOf(listed.body), total: listed.body.total, mcp: rowOf(mcp.structuredContent), mcpTotal: mcp.structuredContent.total },
      { rest: expected, total: 1, mcp: expected, mcpTotal: 1 }, 'three copies of one file and peer are not one row of three copies');
    const got = await rest('get', '/:id', { params: { id: listed.body.conflicts[0].id } });
    assert.deepEqual({ newest: got.body.conflictPath, older: (got.body.olderCopies ?? []).map(o => o.path) },
      { newest: 'doc.conflict-3.txt', older: ['doc.conflict-2.txt', 'doc.conflict-1.txt'] }, 'get does not name the older copies newest first');
  });

  it('another peer, or another original path, is another row of one copy', async () => {
    await copy('doc.conflict-a.txt', 'from a');
    await copy('doc.conflict-b.txt', 'from b', PEER_B);
    await copy('other.conflict-a.txt', 'other from a', PEER_A, 'other.txt');
    const listed = await rest('get', '/', { query: { spaceId: S } });
    const rows = listed.body.conflicts.map(c => [c.originalPath, c.peerInstanceId, c.copies]).sort();
    assert.deepEqual(rows, [['doc.txt', PEER_A.instanceId, 1], ['doc.txt', PEER_B.instanceId, 1], ['other.txt', PEER_A.instanceId, 1]]);
  });

  it('keeps the record under one id for one key, whenever it is written, and that id is fileConflictIdFor of the key', async () => {
    await copy('doc.conflict-1.txt', 'one');
    const first = (await records()).map(r => r._id);
    await acts.conflicts.reset();
    await copy('doc.conflict-2.txt', 'two');
    const second = (await records()).map(r => r._id);
    assert.deepEqual(second, first, 'the same (space, path, peer) was recorded under another id the second time');
    assert.equal(mc.fileConflictIdFor(S, 'doc.txt', PEER_A.instanceId), first[0], 'the record\'s id is not fileConflictIdFor(space, path, peer)');
  });

  it('loses no copy when writers race on one key: one record names every path written', async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `doc.conflict-race-${i}.txt`);
    for (const p of paths) await acts.files.writeFile(S, p, `race ${p}`);
    await Promise.all(paths.map(p => fa.recordFileConflict(S, 'doc.txt', p, PEER_A, { size: Buffer.byteLength(`race ${p}`), sha256: sha(`race ${p}`) })));
    const all = await records();
    assert.equal(all.length, 1, `racing writers left ${all.length} records for one key`);
    assert.deepEqual({ named: pathsOf(all[0]).sort(), copies: 1 + (all[0].olderCopies ?? []).length },
      { named: [...paths].sort(), copies: paths.length }, 'a racing write lost a copy');
  });

  it('past the bound on older copies, deletes an evicted copy whose bytes a kept copy holds, and keeps one with distinct bytes on disk', async () => {
    const bound = fa.MAX_OLDER_COPIES;
    // The oldest copy holds the bytes a kept copy holds too; the second oldest holds bytes no other copy holds. Two writes past the
    // bound evict exactly those two (the record keeps its newest copy and `bound` older ones).
    const total = bound + 3;
    const name = (i) => `doc.conflict-${String(i).padStart(3, '0')}.txt`;
    const text = (i) => (i === 0 ? 'shared bytes' : i === 1 ? 'only copy of these bytes' : i === 10 ? 'shared bytes' : `copy ${i}`);
    for (let i = 0; i < total; i++) await copy(name(i), text(i));
    assert.deepEqual({ duplicateGone: !onDisk(name(0)), distinctKept: onDisk(name(1)) }, { duplicateGone: true, distinctKept: true },
      'eviction did not delete only the copy whose bytes another kept copy holds');
    const all = await records();
    assert.equal(all.length, 1, `the copies of one key were left as ${all.length} records`);
    assert.deepEqual({ older: all[0].olderCopies.length, named: pathsOf(all[0]).includes(name(0)) || pathsOf(all[0]).includes(name(1)) },
      { older: bound, named: false }, 'the record does not hold its newest copy and exactly the bound of older ones');
    for (let i = 2; i < total; i++) assert.ok(onDisk(name(i)), `a kept copy ${name(i)} was deleted`);
  });

  it('the boot fold merges legacy uuid records into one per key, newest first, and a rerun folds only what is left', async () => {
    assert.equal(typeof fold.foldFileConflicts, 'function', 'there is no boot fold (foldFileConflicts in sync/conflict-fold.ts): legacy records stay one per copy');
    const legacy = (p, at, original = 'doc.txt') => ({ _id: randomUUID(), spaceId: S, originalPath: original, conflictPath: p,
      peerInstanceId: PEER_A.instanceId, peerInstanceLabel: PEER_A.label, detectedAt: at });
    await acts.door.coll(S, 'conflicts').insertMany([
      legacy('doc.conflict-1.txt', '2026-09-01T00:00:01.000Z'), legacy('doc.conflict-3.txt', '2026-09-01T00:00:03.000Z'),
      legacy('doc.conflict-2.txt', '2026-09-01T00:00:02.000Z'), legacy('other.conflict-1.txt', '2026-09-01T00:00:01.000Z', 'other.txt'),
    ]);
    for (const p of ['doc.conflict-1.txt', 'doc.conflict-2.txt', 'doc.conflict-3.txt', 'other.conflict-1.txt']) await acts.files.writeFile(S, p, p);
    const view = async () => (await records()).map(r => ({ originalPath: r.originalPath, newest: r.conflictPath, older: (r.olderCopies ?? []).map(o => o.path) }))
      .sort((a, b) => a.originalPath.localeCompare(b.originalPath));
    await fold.foldFileConflicts();
    const folded = await view();
    assert.deepEqual(folded, [
      { originalPath: 'doc.txt', newest: 'doc.conflict-3.txt', older: ['doc.conflict-2.txt', 'doc.conflict-1.txt'] },
      { originalPath: 'other.txt', newest: 'other.conflict-1.txt', older: [] },
    ], 'the fold did not leave one record per key, newest first');
    assert.deepEqual((await records()).map(r => r._id).sort(), ['doc.txt', 'other.txt'].map(o => mc.fileConflictIdFor(S, o, PEER_A.instanceId)).sort(), 'a folded record is not under its derived id');
    await fold.foldFileConflicts();
    assert.deepEqual(await view(), folded, 'a second fold changed what the first left');
    await acts.door.coll(S, 'conflicts').insertOne(legacy('doc.conflict-0.txt', '2026-09-01T00:00:00.000Z'));
    await acts.files.writeFile(S, 'doc.conflict-0.txt', 'zero');
    await fold.foldFileConflicts();
    assert.deepEqual((await view())[0], { originalPath: 'doc.txt', newest: 'doc.conflict-3.txt', older: ['doc.conflict-2.txt', 'doc.conflict-1.txt', 'doc.conflict-0.txt'] },
      'a legacy record left after a fold was not folded by the next run, in its place by time');
  });

  it('the boot fold folds a key with more legacy records than one page, whichever page the record under the key\'s id falls in', async () => {
    // The legacy records are inserted first and the record under the derived id last, so an unsorted read of one page never holds it.
    const LEGACY = 1600;
    const at = (i) => new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString();
    const name = (i) => `doc.conflict-${String(i).padStart(4, '0')}.txt`;
    await acts.door.coll(S, 'conflicts').insertMany(Array.from({ length: LEGACY }, (_, i) => ({ _id: randomUUID(), spaceId: S, originalPath: 'doc.txt',
      conflictPath: name(i), peerInstanceId: PEER_A.instanceId, peerInstanceLabel: PEER_A.label, detectedAt: at(i) })));
    await copy('doc.conflict-now.txt', 'now');
    await fold.foldFileConflicts();
    const all = await records();
    assert.equal(all.length, 1, `one run of the fold left ${all.length} records for one key`);
    assert.deepEqual({ id: all[0]._id, newest: all[0].conflictPath, older: all[0].olderCopies.length, firstOlder: all[0].olderCopies[0].path },
      { id: mc.fileConflictIdFor(S, 'doc.txt', PEER_A.instanceId), newest: 'doc.conflict-now.txt', older: fa.MAX_OLDER_COPIES, firstOlder: name(LEGACY - 1) },
      'the folded record is not the one under the key\'s id, newest first, at the bound');
  });

  it('the conflicts collection has an index on the key the boot fold reads by (original path and peer)', async () => {
    const { SPACE_INDEXES } = await import('../../server/dist/spaces/space-indexes.js');
    const keys = SPACE_INDEXES.filter(ix => ix.part === 'conflicts').map(ix => JSON.stringify(ix.keys));
    assert.ok(keys.includes(JSON.stringify({ originalPath: 1, peerInstanceId: 1 })), `no index serves the fold's read of one key: ${keys.join(' ')}`);
  });

  it('a copy sent again is named once: it is the record\'s newest and is not also one of its older copies', async () => {
    await copy('doc.conflict-a.txt', 'a bytes');
    await copy('doc.conflict-b.txt', 'b bytes');
    await copy('doc.conflict-a.txt', 'a bytes');
    const all = await records();
    assert.equal(all.length, 1);
    assert.deepEqual({ newest: all[0].conflictPath, older: (all[0].olderCopies ?? []).map(o => o.path), a: onDisk('doc.conflict-a.txt'), b: onDisk('doc.conflict-b.txt') },
      { newest: 'doc.conflict-a.txt', older: ['doc.conflict-b.txt'], a: true, b: true }, 'a re-sent copy is named twice, or a copy the record names was deleted');
  });

  describe('what leaves the record past the bound', () => {
    let realUnlink;
    before(() => { realUnlink = fsp.unlink; });
    afterEach(() => { fsp.unlink = realUnlink; });
    const name = (i) => `doc.conflict-${String(i).padStart(3, '0')}.txt`;

    it('a delete of an evicted duplicate that fails never fails the door: the record is written, the bytes stay on disk', async () => {
      const bound = fa.MAX_OLDER_COPIES;
      for (let i = 0; i <= bound; i++) await copy(name(i), 'same bytes');
      fsp.unlink = async function refusing(target, ...rest) {
        if (typeof target === 'string' && path.basename(target) === name(0)) throw Object.assign(new Error('EACCES: injected'), { code: 'EACCES', errno: -13, syscall: 'unlink', path: target });
        return realUnlink.call(this, target, ...rest);
      };
      await copy(name(bound + 1), 'same bytes');
      fsp.unlink = realUnlink;
      const all = await records();
      assert.deepEqual({ records: all.length, newest: all[0].conflictPath, older: all[0].olderCopies.length, leftOnDisk: onDisk(name(0)), named: pathsOf(all[0]).includes(name(0)) },
        { records: 1, newest: name(bound + 1), older: bound, leftOnDisk: true, named: false }, 'a failed delete failed the writer, or the record kept past its bound');
    });

    it('an eviction whose file-system look ran out of time tries no further delete in that call: a hung mount is waited for once, not once per copy', async () => {
      const evicted = ['hung-1.txt', 'hung-2.txt', 'hung-3.txt'];
      for (const p of [...evicted, 'kept.txt']) await acts.files.writeFile(S, p, 'same bytes');
      const at = new Date().toISOString();
      const asCopy = (p) => ({ path: p, detectedAt: at, sha256: sha('same bytes') });
      let tried = 0;
      fsp.unlink = async function hung(target, ...rest) {
        if (typeof target === 'string' && evicted.includes(path.basename(target))) {
          tried++;
          throw Object.assign(new Error('the eviction of a conflict copy did not finish within 10000ms (injected)'), { name: 'TimeBoundEnded' });
        }
        return realUnlink.call(this, target, ...rest);
      };
      await fa.evictCopies(S, 'doc.txt', PEER_A.label, evicted.map(asCopy), [asCopy('kept.txt')]);
      fsp.unlink = realUnlink;
      assert.deepEqual({ tried, left: evicted.filter(onDisk) }, { tried: 1, left: evicted }, 'an eviction kept trying deletes after the file system stopped answering');
    });

    it('writers racing past the bound with the same bytes leave every path the record names on disk', async () => {
      const bound = fa.MAX_OLDER_COPIES;
      const paths = Array.from({ length: bound + 10 }, (_, i) => name(i));
      for (const p of paths) await acts.files.writeFile(S, p, 'same bytes');
      await Promise.all(paths.map(p => fa.recordFileConflict(S, 'doc.txt', p, PEER_A, { size: 10, sha256: sha('same bytes') })));
      const all = await records();
      assert.equal(all.length, 1);
      assert.deepEqual({ named: pathsOf(all[0]).length, missing: pathsOf(all[0]).filter(p => !onDisk(p)) }, { named: bound + 1, missing: [] }, 'an eviction deleted a copy the record still names');
    });
  });

  it('POST /api/conflicts/seed writes through the writer: two seeds of one key are one row of two copies', async () => {
    for (const n of [1, 2]) {
      await acts.files.writeFile(S, `doc.conflict-seed-${n}.txt`, `seed ${n}`);
      const r = await rest('post', '/seed', { body: { _id: `seed-${n}`, spaceId: S, originalPath: 'doc.txt', conflictPath: `doc.conflict-seed-${n}.txt`,
        peerInstanceId: PEER_A.instanceId, peerInstanceLabel: PEER_A.label } });
      assert.ok(r.code < 300, `the seed was refused: ${r.code} ${JSON.stringify(r.body)}`);
    }
    const listed = await rest('get', '/', { query: { spaceId: S } });
    assert.deepEqual(listed.body.conflicts.map(c => ({ conflictPath: c.conflictPath, copies: c.copies })), [{ conflictPath: 'doc.conflict-seed-2.txt', copies: 2 }],
      'two seeds of one key are not one row of two copies: the seed route does not write through the writer');
  });
});
