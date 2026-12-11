/**
 * A conflict's facts about the two files (`original`, `incoming`) are answered only to a token that may read the space's files
 * (bundle-423, Q-85: S1, CQ3).
 *
 * ## The rule
 *
 * `get` of a copy conflict answers `original` and `incoming`, each `{ exists, size, sha256, modifiedAt }`: the original from its files
 * row (and a look at the disk for `exists` and `modifiedAt`), the incoming copy from what the writer recorded. They are a file's size and
 * content hash, so they are another area's content: a token that holds the queue (`dataQuality`) without `files: read` in the space gets
 * neither key, and one that holds both gets both. The REST route and the MCP `get_conflict` answer alike. An original that is gone is
 * `exists: false`, not left out.
 *
 * ## Seen red
 *
 * On 85adc78d2 `get` answers neither key to anyone.
 *
 * Run: node --test testing/standalone/a-conflict-file-fact-needs-the-files-right-db.test.js (own database, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors } from './_file-act-doors.mjs';
import { fakeRes } from './_vote-round-instance.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'filefact';
const PEER = { instanceId: 'filefact-peer', label: 'File fact peer' };
const LOCAL = 'the local bytes of doc.txt';
const INCOMING = 'the incoming bytes, a little longer than the local ones';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const T0 = '2026-09-01T00:00:00.000Z';

let acts, fa, router, getTool, none, MAX_LEGACY_HASH_BYTES;

const rightsOn = (areas) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [S]: { ...none, ...areas } } });
const QUEUE_ONLY = () => rightsOn({ dataQuality: 'read' });
const WITH_FILES = () => rightsOn({ dataQuality: 'read', files: 'read' });

/** `get` of conflict `id` as `rights`, through `door`: the body it answered. */
async function getVia(door, id, rights) {
  if (door === 'REST') {
    const layer = router.stack.find(l => l.route?.path === '/:id' && l.route.methods['get']);
    assert.ok(layer, 'no GET /:id on the conflicts router — re-anchor this test');
    const res = fakeRes();
    await layer.route.stack.at(-1).handle({ method: 'GET', params: { id }, query: {}, body: {}, headers: {}, ip: '127.0.0.1', get: () => undefined,
      authToken: { id: 't', name: 'test', rights } }, res);
    assert.equal(res.code, 200, `GET /api/conflicts/:id answered ${res.code}: ${JSON.stringify(res.body)}`);
    return res.body;
  }
  const r = await getTool.handle({ args: { id }, callSpace: '', callSpaces: [], name: getTool.name, transport: 'mcp', cfg: {}, accessibleSpaces: [],
    accessibleSpaceIds: [S], rights, viewReads: new Map(), rateKey: 'filefact', actor: { tokenId: 't', tokenLabel: 't' } });
  return r.structuredContent;
}
const facts = (body) => ({ hasOriginal: 'original' in body, hasIncoming: 'incoming' in body });
const shape = (f) => (f ? { exists: f.exists, size: f.size, sha256: f.sha256, modifiedAt: typeof f.modifiedAt } : f);

describe('a conflict\'s file facts need the files right (real MongoDB)', { skip }, () => {
  let id;
  before(async () => {
    acts = await openFileActDoors({ suite: 'filefact', space: S });
    fa = await import('../../server/dist/sync/file-agreement.js');
    ({ MAX_LEGACY_HASH_BYTES } = await import('../../server/dist/review/conflict-acts.js'));
    ({ conflictsRouter: router } = await import('../../server/dist/api/conflicts.js'));
    ({ get_conflictTool: getTool } = await import('../../server/dist/mcp/tools/conflicts.js'));
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    none = Object.fromEntries(SPACE_AREAS.map(a => [a, 'none']));
  });
  after(async () => { await acts?.close(); });
  beforeEach(async () => {
    await acts.conflicts.reset();
    await acts.door.coll(S, 'files').deleteMany({});
    fs.rmSync(acts.rootOf(S), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(S), { recursive: true });
    await acts.files.writeFile(S, 'doc.txt', LOCAL);
    await acts.door.coll(S, 'files').insertOne({ _id: 'doc.txt', spaceId: S, path: 'doc.txt', sizeBytes: Buffer.byteLength(LOCAL), sha256: sha(LOCAL), tags: [], createdAt: T0, updatedAt: T0 });
    await acts.files.writeFile(S, 'doc.conflict-peer.txt', INCOMING);
    await fa.recordFileConflict(S, 'doc.txt', 'doc.conflict-peer.txt', PEER, { size: Buffer.byteLength(INCOMING), sha256: sha(INCOMING) });
    id = (await acts.door.coll(S, 'conflicts').findOne({ conflictPath: 'doc.conflict-peer.txt' }))._id;
  });

  for (const door of ['REST', 'MCP']) {
    it(`${door}: an older copy's size and sha256 are answered with the files right, and left out for a token that holds only the queue`, async () => {
      const SECOND = 'a second incoming copy';
      await acts.files.writeFile(S, 'doc.conflict-peer2.txt', SECOND);
      await fa.recordFileConflict(S, 'doc.txt', 'doc.conflict-peer2.txt', PEER, { size: Buffer.byteLength(SECOND), sha256: sha(SECOND) });
      const older = async (rights) => (await getVia(door, id, rights)).olderCopies?.[0];
      const queueOnly = await older(QUEUE_ONLY());
      assert.deepEqual(queueOnly, { path: 'doc.conflict-peer.txt', detectedAt: queueOnly?.detectedAt },
        'a token without files: read was told an older copy\'s size or hash');
      assert.equal(typeof queueOnly?.detectedAt, 'string', 'an older copy has no detection time');
      const withFiles = await older(WITH_FILES());
      assert.deepEqual({ path: withFiles?.path, size: withFiles?.size, sha256: withFiles?.sha256 },
        { path: 'doc.conflict-peer.txt', size: Buffer.byteLength(INCOMING), sha256: sha(INCOMING) }, 'a token with files: read was not told an older copy\'s size and hash');
    });

    it(`${door}: answers original and incoming with the files right, and neither to a token that holds only the queue`, async () => {
      const withFiles = await getVia(door, id, WITH_FILES());
      assert.deepEqual({ original: shape(withFiles.original), incoming: shape(withFiles.incoming) }, {
        original: { exists: true, size: Buffer.byteLength(LOCAL), sha256: sha(LOCAL), modifiedAt: 'string' },
        incoming: { exists: true, size: Buffer.byteLength(INCOMING), sha256: sha(INCOMING), modifiedAt: 'string' },
      }, 'a token with files: read was not told the two files\' facts');
      assert.deepEqual(facts(await getVia(door, id, QUEUE_ONLY())), { hasOriginal: false, hasIncoming: false },
        'a token without files: read was told a file\'s size and hash');
    });

    it(`${door}: an original that is gone is answered exists: false, not left out`, async () => {
      fs.rmSync(path.join(acts.rootOf(S), 'doc.txt'));
      await acts.door.coll(S, 'files').deleteMany({ _id: 'doc.txt' });
      const body = await getVia(door, id, WITH_FILES());
      assert.deepEqual({ original: body.original?.exists, incoming: body.incoming?.exists }, { original: false, incoming: true },
        'a gone original was not said to be gone beside the copy that stands');
    });

    it(`${door}: a record written before copies carried their facts is answered with its size and sha256, and the read leaves the stored record unchanged`, async () => {
      const LEGACY = 'bytes of a copy recorded before its facts were kept';
      await acts.files.writeFile(S, 'legacy.conflict-peer.txt', LEGACY);
      await fa.recordFileConflict(S, 'legacy.txt', 'legacy.conflict-peer.txt', PEER, {});
      const legacyId = (await acts.door.coll(S, 'conflicts').findOne({ conflictPath: 'legacy.conflict-peer.txt' }))._id;
      const before = await acts.door.coll(S, 'conflicts').findOne({ _id: legacyId });
      const body = await getVia(door, legacyId, WITH_FILES());
      assert.deepEqual({ size: body.incoming.size, sha256: body.incoming.sha256 }, { size: Buffer.byteLength(LEGACY), sha256: sha(LEGACY) }, 'the read did not hash the legacy copy');
      assert.deepEqual(await acts.door.coll(S, 'conflicts').findOne({ _id: legacyId }), before, 'a read wrote the copy\'s facts back onto the record');
    });

    it(`${door}: a legacy copy larger than the hashing bound is answered with no size and no sha256`, async () => {
      assert.equal(typeof MAX_LEGACY_HASH_BYTES, 'number', 'conflict-acts does not export MAX_LEGACY_HASH_BYTES (the largest legacy copy a read hashes)');
      await acts.files.writeFile(S, 'big.conflict-peer.txt', 'x');
      fs.truncateSync(path.join(acts.rootOf(S), 'big.conflict-peer.txt'), MAX_LEGACY_HASH_BYTES + 1);
      await fa.recordFileConflict(S, 'big.txt', 'big.conflict-peer.txt', PEER, {});
      const bigId = (await acts.door.coll(S, 'conflicts').findOne({ conflictPath: 'big.conflict-peer.txt' }))._id;
      const body = await getVia(door, bigId, WITH_FILES());
      assert.deepEqual({ exists: body.incoming.exists, size: body.incoming.size, sha256: body.incoming.sha256 },
        { exists: true, size: null, sha256: null }, 'a copy over the bound was hashed on a read');
    });
  }
});
