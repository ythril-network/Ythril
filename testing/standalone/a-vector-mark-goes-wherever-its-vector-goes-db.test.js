/**
 * The mark `embeddingConfiguration` goes wherever its vector goes: every removal of a stored vector removes the mark with it (Q-941, bundle-357).
 *
 * ## What it prevents
 *
 * The mark says which configuration (model, width, prefix scheme) made the vector beside it, and a failed rebuild keeps the vector when the
 * mark names the configuration in force. A mark left behind by a removal describes no vector; worse, it is still there when a later write
 * stores a vector without one (a peer's arrival keeps local fields from the stored copy), and would then vouch for a vector it did not see.
 * Each removal below unset the vector by its own list or by `UNSET_VECTOR` / `UNSET_DERIVED`; each is driven through its real entry against a
 * record holding a vector, its model and its mark, and must leave none of the three.
 *
 * The removals: a failed embed outside a rebuild, a derived row with no text, the suppression sweep, the inline write onto a suppressed
 * record, the strip of a deleted file, the drop of what replaced bytes made, and the chrono content redaction.
 *
 * Run: `npm run test:up`, then node --test testing/standalone/a-vector-mark-goes-wherever-its-vector-goes-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const SPACE = 'general';
const DIMS = 4;
const T0 = '2026-08-01T00:00:00.000Z';
const VECTOR = { embedding: [0.3, 0.3, 0.3, 0.3], embeddingModel: 'the-model', embeddingConfiguration: '["the-model",4,"none"]' };
const VECTOR_FIELDS = Object.keys(VECTOR);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b357-unset-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);

let server, local, mongo, embedRecord, sweep, derivedFields, redaction, derivedText;
const coll = (part) => mongo.col(`${SPACE}_${part}`);
/** The vector's fields still on a stored record. */
const left = async (part, id) => {
  const doc = await coll(part).findOne({ _id: id });
  assert.ok(doc, `${part} ${id} is gone: the removal under test deleted the record`);
  return VECTOR_FIELDS.filter(f => f in doc);
};

describe('every removal of a stored vector removes its mark with it (real MongoDB, real entries)', { skip }, () => {
  before(async () => {
    server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"refused"}}'); });
    });
    local = await listenOnLoopback(server);
    process.env['EMBEDDING_URL'] = local.url;
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'b357u', instanceLabel: 'b357u', spaces: [{ id: SPACE, label: 'General', folders: [] }], networks: [], tokens: [] }, null, 2));
    mongo = await openTestMongo('b357unset');
    (await import('../../server/dist/config/loader.js')).loadConfig();
    embedRecord = await import('../../server/dist/brain/embed-record.js');
    sweep = await import('../../server/dist/brain/suppression-sweep.js');
    derivedFields = await import('../../server/dist/files/derived-fields.js');
    redaction = await import('../../server/dist/brain/chrono-redaction.js');
    derivedText = await import('../../server/dist/brain/derived-text-on-write.js');
  });

  after(async () => {
    await closeTestMongo();
    await local?.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  beforeEach(async () => {
    for (const part of ['entities', 'facts', 'chrono', 'files', 'embed_jobs']) await coll(part).deleteMany({});
  });

  const entity = (id) => ({ _id: id, spaceId: SPACE, name: 'vault', type: 'service', description: 'rotates credentials', tags: [], properties: {}, seq: 1, createdAt: T0, updatedAt: T0, matchedText: 'what it used to say', ...VECTOR });

  it('a failed embed outside a rebuild', async () => {
    await coll('entities').insertOne(entity('e-failed'));
    await assert.rejects(() => embedRecord.embedStoredRecord(SPACE, 'entity', 'e-failed'));
    assert.deepEqual(await left('entities', 'e-failed'), []);
  });

  it('a derived row with no text (its derived fields all go)', async () => {
    await coll('files').insertOne({ _id: 'p.png', spaceId: SPACE, path: 'p.png', tags: [], seq: 1, createdAt: T0, updatedAt: T0 });
    await coll('files').insertOne({ _id: 'p.png#face-chunk0', spaceId: SPACE, path: 'p.png#face-chunk0', parentFileId: 'p.png', chunkIndex: 0, faceEmbedding: [0.1, 0.2, 0.3, 0.4], tags: [], seq: 1, createdAt: T0, updatedAt: T0, matchedText: 'a path', ...VECTOR });
    assert.equal(await embedRecord.embedStoredRecord(SPACE, 'file', 'p.png#face-chunk0'), 'textless');
    assert.deepEqual(await left('files', 'p.png#face-chunk0'), []);
  });

  it('the suppression sweep', async () => {
    await coll('entities').insertOne(entity('e-suppressed'));
    await sweep.sweepSuppressedVectors(SPACE, { suppressEmbeddings: true });
    assert.deepEqual(await left('entities', 'e-suppressed'), []);
  });

  it('the inline write onto a stored record the write leaves suppressed', async () => {
    const out = await derivedText.derivedFieldsForWrite({ text: () => 'vault', vector: null, suppressed: true, onto: 'stored' });
    assert.deepEqual(VECTOR_FIELDS.filter(f => !(f in out.unset)), [], 'the unset of a suppressed write leaves part of the vector');
  });

  it('the strip of a deleted file', async () => {
    await coll('files').insertOne({ _id: 'docs/gone.md', spaceId: SPACE, path: 'docs/gone.md', tags: [], seq: 2, createdAt: T0, updatedAt: T0, deletedAt: T0, sha256: 'a'.repeat(64), matchedText: 'gone', ...VECTOR });
    assert.equal(await derivedFields.stripFlaggedRowsOnce(SPACE, 10), 1);
    assert.deepEqual(await left('files', 'docs/gone.md'), []);
  });

  it('the drop of what replaced bytes made', async () => {
    await coll('files').insertOne({ _id: 'docs/a.md', spaceId: SPACE, path: 'docs/a.md', tags: [], seq: 2, createdAt: T0, updatedAt: T0, sha256: 'a'.repeat(64), matchedText: 'old text', ...VECTOR });
    await coll('files').updateOne({ _id: 'docs/a.md' }, derivedFields.replacedBytesStages('b'.repeat(64), 'arrival'));
    assert.deepEqual(await left('files', 'docs/a.md'), []);
  });

  it('the chrono content redaction', async () => {
    const past = new Date(Date.now() - 60_000);
    await coll('chrono').insertOne({ _id: 'c-lapsed', spaceId: SPACE, title: 'an alert', type: 'event', description: 'the details', tags: [], entityIds: [], startsAt: T0, seq: 1, createdAt: T0, updatedAt: T0, _contentExpireAt: past, matchedText: 'the details', ...VECTOR });
    assert.equal(await redaction.redactLapsedChronoContent(SPACE, new Date()), 1);
    const doc = await coll('chrono').findOne({ _id: 'c-lapsed' });
    assert.equal(doc.contentRedacted, true, 'fixture: the record was redacted');
    assert.deepEqual(await left('chrono', 'c-lapsed'), []);
  });
});
