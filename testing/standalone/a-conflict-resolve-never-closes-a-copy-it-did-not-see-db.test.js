/**
 * A conflict resolution closes only the copies it handled, and says which it could not (bundle-423, Q-83: T1, T2, T3, D1, D-1).
 *
 * ## The rule
 *
 * One row of the queue stands for every copy one peer sent of one file (`recordFileConflict` collapses them). A resolution reads the
 * row, acts on its newest copy and handles each older one, then closes the record only where it still is what it read. So, against a
 * real database and real files, on the REST routes and the MCP tools alike:
 *
 * - a copy recorded between the resolution's read and its delete of the record stays open, and every copy the resolution read is
 *   handled (keep-local deletes each);
 * - an older copy the resolution cannot handle is answered `200 { status: 'partial', olderFailed: [{ path, error }] }`, and the
 *   record keeps only the failed copies;
 * - a retry after a partial answer only deletes what is left: keep-incoming does not move a left copy over the original;
 * - a bulk resolution reports each failed older copy in `failed` (the id and the copy's path) and does not count that id resolved;
 * - a row a crash left with no newest copy is not listed, and a resolution closes it;
 * - keep-incoming whose newest copy is gone places the newest older copy that is there, on a first attempt only; keep-both and
 *   save-to-space handle every copy, and a rename is the newest copy's alone;
 * - a bulk call whose conflicts hold more copies than `MAX_CONFLICT_COPIES_PER_CALL` is refused 400 before any file is touched, and one
 *   at the bound is served.
 *
 * The failure is made where every file fault test makes one: the `fs/promises` default object the stored-bytes door calls `unlink` on
 * (`_path-look-faults.mjs` patches the same object), so the database, the server and the peer are all real. The arrival between the read
 * and the delete is made in the same place: the resolution's first delete of a file first records a further copy through the writer.
 *
 * ## Seen red
 *
 * On 85adc78d2 every copy is its own record: a resolution handles one copy, answers `resolved`, and a retry finds nothing.
 *
 * Run: node --test testing/standalone/a-conflict-resolve-never-closes-a-copy-it-did-not-see-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { escapeRegExp } from '../../scripts/_shared/escape-regexp.mjs';
import { fakeRes } from './_vote-round-instance.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'resolveseen';
/** The space a copy is saved to. */
const T = 'resolveseen-target';
const PEER = { instanceId: 'resolveseen-peer', label: 'Resolve peer' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DOORS = ['REST', 'MCP'];

let acts, fa, tools, router, bounds, ADMIN, realUnlink;

const contextOf = (tool, args, rights) => ({
  args, callSpace: '', callSpaces: [], name: tool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [], accessibleSpaceIds: [S], rights,
  viewReads: new Map(), rateKey: 'resolveseen', actor: { tokenId: 't', tokenLabel: 't' },
});
/** A resolution's answer as `{ status, body }`, from the route or the tool (a tool's refusal is its status and sentence). `choice` is `rename` and `targetSpaceId`. */
async function resolveVia(door, id, action, choice = {}) {
  if (door === 'REST') { const r = await acts.conflicts.resolve(id, action, choice); return { status: r.code, body: r.body }; }
  try { const r = await tools.resolve.handle(contextOf(tools.resolve, { id, action, ...choice }, ADMIN)); return { status: 200, body: r.structuredContent }; } catch (err) { return { status: err.status, body: { error: err.message } }; }
}
async function bulkVia(door, ids, action) {
  if (door === 'REST') { const r = await acts.conflicts.bulk(ids, action); return { status: r.code, body: r.body }; }
  try { const r = await tools.bulk.handle(contextOf(tools.bulk, { ids, action }, ADMIN)); return { status: 200, body: r.structuredContent }; } catch (err) { return { status: err.status, body: { error: err.message } }; }
}
/** A refusal's code as a door says it: REST in the body's `code`, MCP at the end of the refusal's sentence (`toolRefusalOfAct`). */
const codeOf = (body) => body?.code ?? /\(([a-z_]+)\)$/.exec(body?.error ?? '')?.[1];
/** The queue as a door lists it: its rows' ids and its total. */
async function listVia(door) {
  if (door === 'MCP') { const r = (await tools.list.handle(contextOf(tools.list, { space: S }, ADMIN))).structuredContent; return { ids: r.conflicts.map(c => c.id), total: r.total }; }
  const layer = router.stack.find(l => l.route?.path === '/' && l.route.methods['get']);
  assert.ok(layer, 'no GET / on the conflicts router — re-anchor this test');
  const res = fakeRes();
  await layer.route.stack.at(-1).handle({ method: 'GET', params: {}, query: { spaceId: S }, body: {}, headers: {}, ip: '127.0.0.1', get: () => undefined, authToken: { id: 't', name: 'test', rights: ADMIN } }, res);
  return { ids: res.body.conflicts.map(c => c.id), total: res.body.total };
}

/** Write a copy's bytes and record it through the writer. */
async function copy(p, original = 'doc.txt') {
  const text = `incoming ${p}`;
  await acts.files.writeFile(S, p, text);
  await fa.recordFileConflict(S, original, p, PEER, { size: Buffer.byteLength(text), sha256: sha(text) });
}
const onDisk = (p) => fs.existsSync(path.join(acts.rootOf(S), p));
const records = () => acts.door.coll(S, 'conflicts').find({}).toArray();
/** The row's id: the record that names `newest` as its newest copy. */
const rowNaming = async (newest) => (await acts.door.coll(S, 'conflicts').findOne({ conflictPath: newest }))?._id;
/** Every copy path still open in the space: each record's newest and older copies. */
const openPaths = async () => (await records()).flatMap(r => [r.conflictPath, ...(r.olderCopies ?? []).map(o => o.path)]).sort();

/** Make the stored-bytes door's `unlink` refuse (EACCES) every path whose name is in `refused`; `before` runs once, ahead of the first unlink under the space. */
function onUnlink({ refused = [], before } = {}) {
  let ran = false;
  fsp.unlink = async function unlinkUnderTest(target, ...rest) {
    const abs = typeof target === 'string' ? path.resolve(target) : '';
    if (abs.startsWith(path.resolve(acts.rootOf(S)) + path.sep)) {
      if (before && !ran) { ran = true; await before(); }
      if (refused.includes(path.basename(abs))) throw Object.assign(new Error(`EACCES: injected, unlink '${target}'`), { code: 'EACCES', errno: -13, syscall: 'unlink', path: target });
    }
    return realUnlink.call(this, target, ...rest);
  };
  return { ran: () => ran };
}

describe('a conflict resolve never closes a copy it did not see (real MongoDB)', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: 'resolveseen', space: S, otherSpaces: [T] });
    fa = await import('../../server/dist/sync/file-agreement.js');
    bounds = await import('../../server/dist/util/request-bounds.js');
    ({ conflictsRouter: router } = await import('../../server/dist/api/conflicts.js'));
    const m = await import('../../server/dist/mcp/tools/conflicts.js');
    tools = { resolve: m.resolve_conflictTool, bulk: m.bulk_resolve_conflictsTool, list: m.list_conflictsTool };
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    realUnlink = fsp.unlink;
  });
  after(async () => { fsp.unlink = realUnlink; await acts?.close(); });
  beforeEach(async () => {
    await acts.conflicts.reset();
    fs.rmSync(acts.rootOf(S), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(S), { recursive: true });
    fs.rmSync(acts.rootOf(T), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(T), { recursive: true });
    // A copy that is kept has a record, and a name with a record is taken.
    for (const space of [S, T]) await acts.door.coll(space, 'files').deleteMany({});
    await acts.files.writeFile(S, 'doc.txt', 'local doc.txt');
  });
  afterEach(() => { fsp.unlink = realUnlink; });

  for (const door of DOORS) {
    it(`${door}: a copy recorded between the read and the delete stays open, and every copy the resolution read is handled`, async () => {
      await copy('doc.conflict-1.txt');
      await copy('doc.conflict-2.txt');
      await acts.files.writeFile(S, 'doc.conflict-3.txt', 'incoming doc.conflict-3.txt');
      const id = await rowNaming('doc.conflict-2.txt');
      const hook = onUnlink({ before: () => fa.recordFileConflict(S, 'doc.txt', 'doc.conflict-3.txt', PEER, { size: 27, sha256: sha('incoming doc.conflict-3.txt') }) });
      const answer = await resolveVia(door, id, 'keep-local');
      fsp.unlink = realUnlink;
      assert.ok(hook.ran(), 'fixture: the resolution deleted no file, so nothing arrived between its read and its delete');
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.deepEqual(await openPaths(), ['doc.conflict-3.txt'], 'the open copies after the resolution are not exactly the one that arrived during it');
      assert.deepEqual({ one: onDisk('doc.conflict-1.txt'), two: onDisk('doc.conflict-2.txt'), three: onDisk('doc.conflict-3.txt') },
        { one: false, two: false, three: true }, 'a copy the resolution read was left on disk, or the one it did not see was deleted');
    });

    it(`${door}: an older copy that fails is answered partial with its path, and the record keeps only that copy`, async () => {
      for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`);
      const id = await rowNaming('doc.conflict-3.txt');
      onUnlink({ refused: ['doc.conflict-1.txt'] });
      const answer = await resolveVia(door, id, 'keep-local');
      fsp.unlink = realUnlink;
      assert.deepEqual({ status: answer.status, kind: answer.body?.status, failed: (answer.body?.olderFailed ?? []).map(f => f.path) },
        { status: 200, kind: 'partial', failed: ['doc.conflict-1.txt'] }, `a failed older copy was not answered partial: ${JSON.stringify(answer.body)}`);
      assert.equal(typeof answer.body.olderFailed[0].error, 'string', 'a failed copy carries no sentence');
      assert.doesNotMatch(answer.body.olderFailed[0].error, new RegExp(escapeRegExp(acts.rootOf(S))), 'the sentence names the server\'s data path');
      assert.deepEqual({ open: await openPaths(), two: onDisk('doc.conflict-2.txt'), three: onDisk('doc.conflict-3.txt') },
        { open: ['doc.conflict-1.txt'], two: false, three: false }, 'the record does not keep only the failed copy');
    });

    it(`${door}: a retry after a partial answer only deletes what is left; keep-incoming does not place it over the original`, async () => {
      for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`);
      const id = await rowNaming('doc.conflict-3.txt');
      onUnlink({ refused: ['doc.conflict-1.txt'] });
      const first = await resolveVia(door, id, 'keep-local');
      fsp.unlink = realUnlink;
      assert.equal(first.body?.status, 'partial', `the first resolution was not partial: ${JSON.stringify(first.body)}`);
      const retry = await resolveVia(door, id, 'keep-incoming');
      assert.deepEqual({ status: retry.status, kind: retry.body?.status, open: await openPaths(), left: onDisk('doc.conflict-1.txt'),
        original: fs.readFileSync(path.join(acts.rootOf(S), 'doc.txt'), 'utf8') },
      { status: 200, kind: 'resolved', open: [], left: false, original: 'local doc.txt' }, `the retry did more than delete what was left: ${JSON.stringify(retry.body)}`);
    });

    it(`${door}: bulk reports each failed older copy in failed, by id and path, and does not count that id resolved`, async () => {
      for (const n of [1, 2]) await copy(`doc.conflict-${n}.txt`);
      await copy('other.conflict-1.txt', 'other.txt');
      const docRow = await rowNaming('doc.conflict-2.txt');
      const otherRow = await rowNaming('other.conflict-1.txt');
      onUnlink({ refused: ['doc.conflict-1.txt'] });
      const answer = await bulkVia(door, [docRow, otherRow], 'keep-local');
      fsp.unlink = realUnlink;
      assert.deepEqual({ status: answer.status, resolved: answer.body?.resolved, failed: (answer.body?.failed ?? []).map(f => [f.id, f.path]) },
        { status: 200, resolved: 1, failed: [[docRow, 'doc.conflict-1.txt']] }, `bulk did not report the failed older copy: ${JSON.stringify(answer.body)}`);
      assert.deepEqual(await openPaths(), ['doc.conflict-1.txt'], 'the bulk resolution left other copies open, or closed the failed one');
    });

    it(`${door}: a row left with no newest copy by a crash between the writes that close it is out of the list, and a resolution closes it`, async () => {
      for (const n of [1, 2]) await copy(`doc.conflict-${n}.txt`);
      const id = await rowNaming('doc.conflict-2.txt');
      // What `closeHandledCopies` leaves when it stops after the write that takes every handled copy out and before the one that deletes the row.
      await acts.door.coll(S, 'conflicts').updateOne({ _id: id }, { $set: { conflictPath: null, olderCopies: [] } });
      assert.deepEqual(await listVia(door), { ids: [], total: 0 }, 'the queue lists a row that has no copy to show');
      const answer = await resolveVia(door, id, 'keep-local');
      assert.deepEqual({ status: answer.status, kind: answer.body?.status, records: (await records()).length },
        { status: 200, kind: 'resolved', records: 0 }, `the resolution did not close a row with no newest copy: ${JSON.stringify(answer.body)}`);
    });

    it(`${door}: keep-incoming whose newest copy is gone places the newest older copy that is there, and deletes the rest`, async () => {
      for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`);
      const id = await rowNaming('doc.conflict-3.txt');
      fs.rmSync(path.join(acts.rootOf(S), 'doc.conflict-3.txt'));
      const answer = await resolveVia(door, id, 'keep-incoming');
      assert.deepEqual({ status: answer.status, kind: answer.body?.status, open: await openPaths(), one: onDisk('doc.conflict-1.txt'), two: onDisk('doc.conflict-2.txt'),
        original: fs.readFileSync(path.join(acts.rootOf(S), 'doc.txt'), 'utf8') },
      { status: 200, kind: 'resolved', open: [], one: false, two: false, original: 'incoming doc.conflict-2.txt' }, `keep-incoming did not fall back to the newest copy that is there: ${JSON.stringify(answer.body)}`);
    });

    it(`${door}: keep-incoming on a row a failed delete already marked places nothing: its copies are only deleted`, async () => {
      for (const n of [1, 2]) await acts.files.writeFile(S, `doc.conflict-${n}.txt`, `incoming doc.conflict-${n}.txt`);
      // The newest copy (3) is gone, so a first attempt would place copy 2; `deleteOnlyPaths` says an earlier attempt failed to delete copy 1.
      await acts.door.coll(S, 'conflicts').insertOne({ _id: 'marked', spaceId: S, originalPath: 'doc.txt', conflictPath: 'doc.conflict-3.txt', detectedAt: '2026-09-01T00:00:03.000Z',
        peerInstanceId: PEER.instanceId, peerInstanceLabel: PEER.label, deleteOnlyPaths: ['doc.conflict-1.txt'],
        olderCopies: [{ path: 'doc.conflict-2.txt', detectedAt: '2026-09-01T00:00:02.000Z' }, { path: 'doc.conflict-1.txt', detectedAt: '2026-09-01T00:00:01.000Z' }] });
      const answer = await resolveVia(door, 'marked', 'keep-incoming');
      assert.deepEqual({ status: answer.status, kind: answer.body?.status, resolved: answer.body?.resolved, open: await openPaths(), one: onDisk('doc.conflict-1.txt'), two: onDisk('doc.conflict-2.txt'),
        original: fs.readFileSync(path.join(acts.rootOf(S), 'doc.txt'), 'utf8') },
      { status: 200, kind: 'resolved', resolved: 'nothing-to-place', open: [], one: false, two: false, original: 'local doc.txt' }, `a retry placed a copy over the original: ${JSON.stringify(answer.body)}`);
    });

    it(`${door}: keep-both leaves every copy at its own path and closes the row; a rename moves the newest copy only`, async () => {
      for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`);
      const plain = await resolveVia(door, await rowNaming('doc.conflict-3.txt'), 'keep-both');
      assert.deepEqual({ status: plain.status, open: await openPaths(), on: [1, 2, 3].map(n => onDisk(`doc.conflict-${n}.txt`)) },
        { status: 200, open: [], on: [true, true, true] }, `keep-both moved or deleted a copy: ${JSON.stringify(plain.body)}`);
      await acts.conflicts.reset();
      await copy('doc.conflict-4.txt');
      await copy('doc.conflict-5.txt');
      const renamed = await resolveVia(door, await rowNaming('doc.conflict-5.txt'), 'keep-both', { rename: 'kept-both.txt' });
      assert.deepEqual({ status: renamed.status, open: await openPaths(), renamed: onDisk('kept-both.txt'), newest: onDisk('doc.conflict-5.txt'), older: onDisk('doc.conflict-4.txt') },
        { status: 200, open: [], renamed: true, newest: false, older: true }, `the rename was not applied to the newest copy alone: ${JSON.stringify(renamed.body)}`);
    });

    it(`${door}: save-to-space moves every copy to the target under its own name, and a rename names the newest copy only`, async () => {
      for (const n of [1, 2, 3]) await copy(`doc.conflict-${n}.txt`);
      const saved = await resolveVia(door, await rowNaming('doc.conflict-3.txt'), 'save-to-space', { targetSpaceId: T });
      assert.deepEqual({ status: saved.status, open: await openPaths(), there: [1, 2, 3].map(n => acts.onDiskIn(T, `doc.conflict-${n}.txt`)), here: [1, 2, 3].map(n => onDisk(`doc.conflict-${n}.txt`)) },
        { status: 200, open: [], there: [true, true, true], here: [false, false, false] }, `save-to-space did not move every copy: ${JSON.stringify(saved.body)}`);
      await acts.conflicts.reset();
      await copy('doc.conflict-4.txt');
      await copy('doc.conflict-5.txt');
      const renamed = await resolveVia(door, await rowNaming('doc.conflict-5.txt'), 'save-to-space', { targetSpaceId: T, rename: 'saved.txt' });
      assert.deepEqual({ status: renamed.status, open: await openPaths(), named: acts.onDiskIn(T, 'saved.txt'), newestOwn: acts.onDiskIn(T, 'doc.conflict-5.txt'), older: acts.onDiskIn(T, 'doc.conflict-4.txt') },
        { status: 200, open: [], named: true, newestOwn: false, older: true }, `the rename was not applied to the newest copy alone: ${JSON.stringify(renamed.body)}`);
    });

    it(`${door}: a bulk call whose conflicts hold more copies than the bound is refused 400 and touches no file`, async () => {
      const { rows, ids } = await seedRowsHolding(bounds.MAX_CONFLICT_COPIES_PER_CALL + 1);
      const answer = await bulkVia(door, ids, 'keep-local');
      assert.deepEqual({ status: answer.status, mentionsCopies: /copies/.test(JSON.stringify(answer.body)), code: codeOf(answer.body), records: (await records()).length, newestOnDisk: rows.filter(r => onDisk(r.conflictPath)).length },
        { status: 400, mentionsCopies: true, code: 'too_many_copies', records: rows.length, newestOnDisk: rows.length }, `an over-bound bulk call was not refused whole, with its code: ${JSON.stringify(answer.body).slice(0, 300)}`);
    });
  }

  it('a bulk call whose conflicts hold exactly the bound of copies is served', async () => {
    const { rows, ids } = await seedRowsHolding(bounds.MAX_CONFLICT_COPIES_PER_CALL);
    const answer = await bulkVia('REST', ids, 'keep-local');
    assert.deepEqual({ status: answer.status, resolved: answer.body?.resolved, failed: answer.body?.failed?.length, records: (await records()).length },
      { status: 200, resolved: rows.length, failed: 0, records: 0 }, `a call at the bound was refused or failed: ${JSON.stringify(answer.body).slice(0, 300)}`);
  });
});

/**
 * Rows that hold `copies` copies in all, as full as a record gets (a newest copy and the bound of older ones) and one more row for the rest: each
 * newest copy is a file on disk, the older ones are named and not there (a delete of a missing copy is nothing to do).
 */
async function seedRowsHolding(copies) {
  const perRow = fa.MAX_OLDER_COPIES + 1;
  const sizes = [...Array(Math.floor(copies / perRow)).fill(perRow), ...(copies % perRow > 0 ? [copies % perRow] : [])];
  const rows = sizes.map((n, i) => ({ _id: `bulk-row-${i}`, spaceId: S, originalPath: `bulk-${i}.txt`, conflictPath: `bulk-${i}.conflict-0.txt`, detectedAt: '2026-09-01T00:00:00.000Z',
    peerInstanceId: PEER.instanceId, peerInstanceLabel: PEER.label,
    olderCopies: Array.from({ length: n - 1 }, (_, k) => ({ path: `bulk-${i}.conflict-${k + 1}.txt`, detectedAt: '2026-08-01T00:00:00.000Z' })) }));
  for (const r of rows) await acts.files.writeFile(S, r.conflictPath, 'incoming');
  await acts.door.coll(S, 'conflicts').insertMany(rows);
  return { rows, ids: rows.map(r => r._id) };
}
