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
 * - `POST /api/conflicts/seed` writes through the same writer: two seeds of one key are one row.
 *
 * ## Seen red
 *
 * On 85adc78d2 every write inserts its own record under a fresh uuid, there is no fold, and the seed route inserts what it is sent.
 *
 * Run: node --test testing/standalone/a-conflict-copy-of-one-file-and-peer-is-one-row-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

let acts, fa, mc, router, listTool, ADMIN;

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
    const idFor = fa.fileConflictIdFor ?? mc.fileConflictIdFor;
    assert.equal(typeof idFor === 'function' ? idFor(S, 'doc.txt', PEER_A.instanceId) : idFor, first[0], 'the record\'s id is not fileConflictIdFor(space, path, peer)');
  });

  it('loses no copy when writers race on one key: one record names every path written', async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `doc.conflict-race-${i}.txt`);
    for (const p of paths) await acts.files.writeFile(S, p, `race ${p}`);
    await Promise.all(paths.map(p => fa.recordFileConflict(S, 'doc.txt', p, PEER_A, { size: Buffer.byteLength(`race ${p}`), sha256: sha(`race ${p}`) })));
    const all = await records();
    assert.equal(all.length, 1, `racing writers left ${all.length} records for one key`);
    assert.deepEqual({ named: pathsOf(all[0]).sort(), copies: all[0].copies ?? 1 + (all[0].olderCopies ?? []).length },
      { named: [...paths].sort(), copies: paths.length }, 'a racing write lost a copy');
  });

  it('past the bound on older copies, deletes an evicted copy whose bytes a kept copy holds, and keeps one with distinct bytes on disk', async () => {
    const bound = typeof fa.MAX_OLDER_COPIES === 'number' ? fa.MAX_OLDER_COPIES : 50;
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
    assert.equal(typeof fa.foldFileConflicts, 'function', 'there is no boot fold (foldFileConflicts in sync/file-agreement.ts): legacy records stay one per copy');
    const legacy = (p, at, original = 'doc.txt') => ({ _id: randomUUID(), spaceId: S, originalPath: original, conflictPath: p,
      peerInstanceId: PEER_A.instanceId, peerInstanceLabel: PEER_A.label, detectedAt: at });
    await acts.door.coll(S, 'conflicts').insertMany([
      legacy('doc.conflict-1.txt', '2026-09-01T00:00:01.000Z'), legacy('doc.conflict-3.txt', '2026-09-01T00:00:03.000Z'),
      legacy('doc.conflict-2.txt', '2026-09-01T00:00:02.000Z'), legacy('other.conflict-1.txt', '2026-09-01T00:00:01.000Z', 'other.txt'),
    ]);
    for (const p of ['doc.conflict-1.txt', 'doc.conflict-2.txt', 'doc.conflict-3.txt', 'other.conflict-1.txt']) await acts.files.writeFile(S, p, p);
    const view = async () => (await records()).map(r => ({ originalPath: r.originalPath, newest: r.conflictPath, older: (r.olderCopies ?? []).map(o => o.path) }))
      .sort((a, b) => a.originalPath.localeCompare(b.originalPath));
    await fa.foldFileConflicts();
    const folded = await view();
    assert.deepEqual(folded, [
      { originalPath: 'doc.txt', newest: 'doc.conflict-3.txt', older: ['doc.conflict-2.txt', 'doc.conflict-1.txt'] },
      { originalPath: 'other.txt', newest: 'other.conflict-1.txt', older: [] },
    ], 'the fold did not leave one record per key, newest first');
    const idFor = fa.fileConflictIdFor ?? mc.fileConflictIdFor;
    assert.deepEqual((await records()).map(r => r._id).sort(), ['doc.txt', 'other.txt'].map(o => idFor(S, o, PEER_A.instanceId)).sort(), 'a folded record is not under its derived id');
    await fa.foldFileConflicts();
    assert.deepEqual(await view(), folded, 'a second fold changed what the first left');
    await acts.door.coll(S, 'conflicts').insertOne(legacy('doc.conflict-0.txt', '2026-09-01T00:00:00.000Z'));
    await acts.files.writeFile(S, 'doc.conflict-0.txt', 'zero');
    await fa.foldFileConflicts();
    assert.deepEqual((await view())[0], { originalPath: 'doc.txt', newest: 'doc.conflict-3.txt', older: ['doc.conflict-2.txt', 'doc.conflict-1.txt', 'doc.conflict-0.txt'] },
      'a legacy record left after a fold was not folded by the next run, in its place by time');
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
