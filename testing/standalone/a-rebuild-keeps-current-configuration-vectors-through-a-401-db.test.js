/**
 * A reindex under a misconfigured embedder (a wrong key, every call answered 401) keeps every stored vector whose mark names the
 * configuration in force, through the job's last try, on every kind of record (Q-941, bundle-357).
 *
 * ## The defect
 *
 * Nothing recorded which configuration built a vector, so the rebuild could not tell a vector that is still right from one of a previous
 * width or prefix scheme, and took the fourth row of `failureLeavesStoredVectorRight` for every record: kept while the job will be tried
 * again, unset on its last try. A reindex started under a wrong key therefore ended with a space that had no vectors at all, also where
 * every vector was right, and recall stayed blind until the embedder was fixed and a whole reindex ran.
 *
 * ## The rule this file states
 *
 * Every stored vector carries `embeddingConfiguration`, the JSON array `[model, width, prefixScheme]` of the configuration that made it.
 * A rebuild whose job ends failed keeps a vector whose mark is the configuration in force when the job ends (row 3), and unsets one whose
 * mark is absent or names another configuration on the last try (row 4, the two controls). The configuration in force is checked against
 * the `target` a real `startReindex` stamped on its run.
 *
 * Run: `npm run test:up`, then node --test testing/standalone/a-rebuild-keeps-current-configuration-vectors-through-a-401-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const skip = await mongoSkipReason();
const SPACE = 'general';
const DIMS = 4;
const OLD_VECTOR = [0.25, 0.25, 0.25, 0.25];
const T0 = '2026-08-01T00:00:00.000Z';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b357-401-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
delete process.env['EMBEDDING_PREFIX_SCHEME'];

let server, local, mongo, loader, reindex, queue, worker, embedRecord, spaceCollection;
const coll = (part) => mongo.col(spaceCollection(SPACE, part));
const COLL = { entity: 'entities', fact: 'facts', edge: 'edges', chrono: 'chrono', file: 'files' };

/** Every embed call the stub refused: the proof that the rebuild really called the embedder. */
let refused = 0;

/** The records a reindex finds, each `[type, doc]`. */
function records() {
  const e = (id, name) => ({ _id: id, spaceId: SPACE, name, type: 'service', description: `the ${name} service`, tags: [], properties: {}, seq: 1, createdAt: T0, updatedAt: T0 });
  return [
    ['entity', e('e-vault', 'vault')],
    ['entity', e('e-gate', 'gate')],
    ['entity', e('e-unmarked', 'unmarked')],
    ['entity', e('e-other-scheme', 'other scheme')],
    ['fact', { _id: 'f-1', spaceId: SPACE, fact: 'the vault rotates credentials nightly', tags: [], entityIds: [], seq: 1, createdAt: T0, updatedAt: T0 }],
    ['chrono', { _id: 'c-1', spaceId: SPACE, title: 'credential rotation', type: 'event', status: 'completed', description: 'the nightly rotation ran', startsAt: T0, tags: [], entityIds: [], seq: 1, createdAt: T0, updatedAt: T0 }],
    ['edge', { _id: 'g-1', spaceId: SPACE, from: 'e-vault', to: 'e-gate', label: 'guards', tags: [], properties: {}, seq: 1, createdAt: T0, updatedAt: T0 }],
    ['file', { _id: 'docs/a.pdf#chunk0', spaceId: SPACE, path: 'docs/a.pdf#chunk0', parentFileId: 'docs/a.pdf', chunkIndex: 0, headingText: 'Rotation', content: 'keys are rotated every night', tags: [], seq: 1, createdAt: T0, updatedAt: T0 }],
  ];
}

describe('a reindex under an embedder that answers 401 keeps the vectors of the configuration in force (real MongoDB, real sweep, real worker)', { skip }, () => {
  before(async () => {
    server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => { refused++; res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":"invalid api key"}'); });
    });
    local = await listenOnLoopback(server);
    process.env['EMBEDDING_URL'] = local.url;
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'b357', instanceLabel: 'b357', spaces: [{ id: SPACE, label: 'General', folders: [] }], networks: [], tokens: [] }, null, 2));
    mongo = await openTestMongo('b357rebuild401');
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    ({ spaceCollection } = await import('../../server/dist/db/space-collection.js'));
    reindex = await import('../../server/dist/brain/reindex.js');
    queue = await import('../../server/dist/brain/embed-queue.js');
    worker = await import('../../server/dist/brain/embed-worker.js');
    embedRecord = await import('../../server/dist/brain/embed-record.js');
  });

  after(async () => {
    reindex?.stopReindexWatcher();
    await closeTestMongo();
    await local?.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('every marked vector and its mark survive the jobs\' last tries; an unmarked one and one of another scheme are unset', async () => {
    for (const part of [...Object.values(COLL), 'embedJobs', 'reindexRun']) await coll(part).deleteMany({});
    queue.resetEmbedPendingHint();

    // The configuration in force: the model configured, the width configured, and the effective scheme of an HTTP endpoint under `auto`.
    // The run `startReindex` stamps below is held to it, so the marks are of the configuration the code itself says is in force.
    const inForceTarget = { model: loader.getEmbeddingConfig().model, dimensions: DIMS, prefixScheme: 'none' };
    const inForce = JSON.stringify([inForceTarget.model, inForceTarget.dimensions, inForceTarget.prefixScheme]);
    const markOf = (id) => id === 'e-unmarked' ? undefined : id === 'e-other-scheme' ? JSON.stringify([inForceTarget.model, DIMS, 'nomic']) : inForce;

    // The parent of the chunk, with no vector of its own: a file row a reindex also walks.
    await coll('files').insertOne({ _id: 'docs/a.pdf', spaceId: SPACE, path: 'docs/a.pdf', tags: [], description: 'the rotation runbook', sizeBytes: 10, seq: 1, createdAt: T0, updatedAt: T0 });
    const seeded = [];
    for (const [type, doc] of records()) {
      const text = await embedRecord.buildEmbedText(SPACE, type, doc);
      assert.equal(typeof text, 'string', `fixture: ${type} ${doc._id} has a text`);
      const mark = markOf(doc._id);
      await coll(COLL[type]).insertOne({
        ...doc, embedding: OLD_VECTOR, embeddingModel: inForceTarget.model, matchedText: text, ...(mark === undefined ? {} : { embeddingConfiguration: mark }),
      });
      seeded.push({ type, id: doc._id, text, mark });
    }

    const decision = await reindex.planReindex({ spaceId: SPACE, space: loader.getConfig().spaces.find(s => s.id === SPACE) });
    assert.equal(decision.ok, true, JSON.stringify(decision));
    await reindex.startReindex(decision.plan);
    const run = await coll('reindexRun').findOne({ _id: 'run' });
    assert.deepEqual({ ...run.target, dimensions: Number(run.target.dimensions) }, inForceTarget,
      'fixture: the run is built for the configuration the marks name (model, width, effective prefix scheme)');
    await backgroundSettled({ space: SPACE, kind: 'reindex-sweep' }, { what: 'the reindex sweep', timeout: 20_000 });
    assert.equal((await coll('reindexRun').findOne({ _id: 'run' }))?.sweepComplete, true, 'the sweep is not complete once it settled: it ran untracked');

    for (const { type, id } of seeded) {
      assert.ok(await coll('embedJobs').findOne({ recordType: type, recordId: id, rebuild: true }), `the sweep queued no rebuild of ${type} ${id}`);
    }

    // Every job runs to its end: each try's backoff is waived, and the loop ends when nothing is left pending.
    for (let round = 0; round < 50; round++) {
      await coll('embedJobs').updateMany({ status: 'pending' }, { $set: { claimableAfter: null } });
      queue.resetEmbedPendingHint();
      let ran = 0;
      while (await worker.runOneEmbedJob()) ran++;
      if (ran === 0 && await coll('embedJobs').countDocuments({ status: { $in: ['pending', 'processing'] } }) === 0) break;
    }
    const left = await coll('embedJobs').find({ status: { $ne: 'failed' } }).toArray();
    assert.deepEqual(left.map(j => `${j.recordType} ${j.recordId} ${j.status}`), [], 'every job ended failed');
    assert.ok(refused >= seeded.length * queue.MAX_EMBED_ATTEMPTS, `the embedder was asked ${refused} times`);

    await reindex.reindexRunTick();
    assert.equal(await coll('reindexRun').findOne({ _id: 'run' }), null, 'the run is finished: failed jobs do not hold it open');

    // The rule first: every vector of the configuration in force, on every kind of record, is still there with its mark.
    const unset = [];
    for (const { type, id, text, mark } of seeded.filter(s => s.mark === inForce)) {
      const doc = await coll(COLL[type]).findOne({ _id: id });
      assert.equal(doc.matchedText, text, `${type} ${id}: the lexical channel keeps the text it has`);
      if (!Array.isArray(doc.embedding)) { unset.push(`${type} ${id}`); continue; }
      assert.deepEqual(doc.embedding, OLD_VECTOR, `${type} ${id}: the vector was changed`);
      assert.equal(doc.embeddingConfiguration, mark, `${type} ${id}: the mark went while the vector stayed`);
      assert.equal(doc.embeddingModel, inForceTarget.model);
    }
    assert.deepEqual(unset, [], `the jobs' last tries stripped vectors of the configuration in force: ${unset.join(', ')}`);

    // The controls: a vector nothing says is right (no mark, or the mark of another scheme) goes on the last try, and its mark with it.
    for (const { type, id, text, mark } of seeded.filter(s => s.mark !== inForce)) {
      const doc = await coll(COLL[type]).findOne({ _id: id });
      assert.equal(doc.matchedText, text, `${type} ${id}: the lexical channel keeps the text it has`);
      assert.equal(doc.embedding, undefined, `${type} ${id} (mark ${mark ?? 'absent'}): a vector nothing says is right outlived the last try`);
      assert.equal(doc.embeddingModel, undefined, `${type} ${id}: the model stamp outlived its vector`);
      assert.equal(doc.embeddingConfiguration, undefined, `${type} ${id}: the mark outlived its vector`);
    }
  });
});
