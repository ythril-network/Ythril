/**
 * A record saved without waiting for its embedding is found by the next recall at once, by its real vector score (Q-980).
 *
 * ## The defect
 *
 * A save that does not wait stores the record with no vector and queues a job. Until the job runs, recall cannot see it: the vector
 * index never holds a record with no vector, the fresh-write scan scored only records that hold one (`HOLDS_VECTOR` in its `$match`),
 * and the text lane found the record and then dropped it (an empty vector pool, and `introduceLexicalOnly` skips a hit with no
 * `embedding`). An agent that saves and then recalls did not see its own write.
 *
 * ## What this pins
 *
 * - The record is found by an immediate recall of its text, on REST recall, MCP recall and recallGlobal, twenty times in a row.
 * - Its score is the vector score of the text its job will embed, so it sits where it will sit once the index has it, and the scores
 *   and order of the records that hold vectors do not move.
 * - Recall keeps its meaning of a record owed no vector (suppressed, an attributed claim: no job), of filters, tags and the file flag,
 *   and of the window; the embeds are capped, cached, and a failed one leaves the record out and is counted.
 *
 * The embed worker is never started in this process, so a saved record keeps no vector for the whole case. The embedder is an HTTP stub
 * that maps a text to a bag-of-words vector, with the nomic task prefixes on, so a document embed (`search_document: `) is told apart
 * from a query embed (`search_query: `) and counted.
 *
 * Case 12 of the design (a reranker stub) is not here: the rerank pool takes the hit as any member, and nothing in this change touches it.
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/recall-finds-a-record-saved-before-it-db.test.js
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { waitUntilServing } from './_vector-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { routeHandler, viaRest as restDoor, viaMcp as mcpDoor } from '../_shared/route-and-tool-doors.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();

const DIMS = 64;
const S1 = 'q980a';
const S2 = 'q980b';
const S3 = 'q980c';
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
process.env['EMBEDDING_PREFIX_SCHEME'] = 'nomic';
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';
delete process.env['YTHRIL_HYBRID_SEARCH'];

const DOC = 'search_document: ';
const QUERY = 'search_query: ';
const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();

/** The words of a text, as the stub hashes them. */
const words = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** A unit bag-of-words vector: one bucket per word, so texts sharing words are near and texts sharing none are orthogonal. */
function stubVec(text) {
  const v = new Array(DIMS).fill(0);
  for (const w of words(text)) {
    let h = 2166136261;
    for (const ch of w) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
    v[h % DIMS] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map(x => x / n);
}

/** The embedder: answers `stubVec` of the text past its task prefix, logs every input, and can refuse document inputs. */
async function startEmbedder() {
  const inputs = [];
  const state = { refuseDocuments: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = (Array.isArray(input) ? input : [input]).map(String);
      inputs.push(...texts);
      if (state.refuseDocuments && texts.some(t => t.startsWith(DOC))) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'the embedder refuses this input' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((t, index) => ({ index, embedding: stubVec(t.replace(/^search_(document|query): /, '')) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { inputs, state, close };
}

let door, embedder, recallHandler, score, scoresAgree, buildEmbedText, fresh, registry, recallMod, embedStoredRecord;
/** Records this file inserted straight into a collection, removed after each case so no case sees another's. */
const inserted = [];

const documentEmbeds = () => embedder.inputs.filter(t => t.startsWith(DOC));
const viaRest = (body) => restDoor(recallHandler, body, { rights: door.ADMIN });
const viaMcp = (args) => mcpDoor(door.callTool, 'recall', args, { rights: door.ADMIN });
const DOORS = [
  ['REST POST /api/brain/recall', viaRest],
  ['MCP recall', viaMcp],
];
const hitsOf = (answer) => answer.body?.results ?? [];
const idOf = (hit) => String(hit.record?._id ?? hit._id);
const idsOf = (answer) => hitsOf(answer).map(idOf);
const counterValue = async (counter) => (await counter.get()).values[0]?.value ?? 0;

/** Save a fact through MCP `save_fact` without waiting for its embedding (and without the duplicate check, which embeds inline). */
async function saveFact(space, fact, extra = {}) {
  const r = await door.call('save_fact', { space, fact, checkDuplicates: false, ...extra });
  assert.ok(!r.result.isError, `save_fact refused: ${r.text.slice(0, 300)}`);
  const doc = await door.coll(space, 'facts').findOne({ fact });
  assert.ok(doc, `the saved fact '${fact}' is stored`);
  assert.ok(!Array.isArray(doc.embedding) || doc.embedding.length === 0, 'fixture check: the fact was saved with no vector');
  return doc;
}

/** Insert a fact straight into the collection, owed a vector (a job row) unless `owed: false`, landed newest. */
let landing = 1_000_000_000;
async function insertFact(space, id, text, { owed = true, vector = null, updatedAt = new Date().toISOString(), extra = {} } = {}) {
  const pos = ++landing;
  await door.coll(space, 'facts').insertOne({ _id: id, spaceId: space, fact: text, tags: [], matchedText: text, seq: pos, pos, posAtSeq: pos,
    ...(vector ? { embedding: vector, embeddingModel: (await import('../../server/dist/config/loader.js')).getEmbeddingConfig().model } : {}),
    createdAt: updatedAt, updatedAt, ...extra });
  if (owed) await door.coll(space, 'embed_jobs').insertOne({ _id: `fact:${id}`, status: 'pending', spaceId: space, recordType: 'fact', recordId: id });
  inserted.push({ space, coll: 'facts', id, job: owed ? `fact:${id}` : null });
}

describe('recall finds a record saved before it (Q-980)', { skip }, () => {
  before(async () => {
    // Before the config is loaded, which reads EMBEDDING_URL.
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q980recall', spaces: [S1, S2, S3].map(id => ({ id, label: id, folders: [] })) });
    door.callTool = (await import('../../server/dist/mcp/call-tool.js')).callTool;
    const { searchRouter } = await import('../../server/dist/api/brain/search.js');
    recallHandler = routeHandler(searchRouter, '/recall');
    ({ atlasVectorScore: score, scoresAgree } = await import('../../server/dist/brain/vector-score.js'));
    ({ buildEmbedText, embedStoredRecord } = await import('../../server/dist/brain/embed-record.js'));
    fresh = await import('../../server/dist/brain/fresh-writes.js');
    registry = await import('../../server/dist/metrics/recall-fresh-unembedded-metrics.js');
    recallMod = await import('../../server/dist/brain/recall.js');
    const model = (await import('../../server/dist/config/loader.js')).getEmbeddingConfig().model;

    // Thirty indexed facts an hour old (outside the window, so only the index serves them), placed by their own words.
    const seedTexts = Array.from({ length: 30 }, (_, i) => `seed ${['amber', 'ledger', 'amber ledger', 'cinder'][i % 4]} row${i}`);
    for (const space of [S1, S2, S3]) {
      await door.coll(space, 'facts').insertMany(seedTexts.map((text, i) => ({
        _id: `${space}-seed-${String(i).padStart(2, '0')}`, spaceId: space, fact: text, tags: [], matchedText: text,
        embedding: stubVec(text), embeddingModel: model, seq: i + 1, pos: i + 1, posAtSeq: i + 1, createdAt: HOUR_AGO, updatedAt: HOUR_AGO,
      })));
    }
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    await Promise.all([S1, S2, S3].map(s => presence.reconcileSpaceSearchIndexes(s, { waitForReady: true })));
    for (const space of [S1, S2, S3]) await waitUntilServing(door.mongo, `${space}_facts`, `${space}_facts_embedding`, { dims: DIMS, n: 30 });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
  });

  afterEach(async () => {
    for (const r of inserted.splice(0)) {
      await door.coll(r.space, r.coll).deleteOne({ _id: r.id });
      if (r.job) await door.coll(r.space, 'embed_jobs').deleteOne({ _id: r.job });
    }
    embedder.state.refuseDocuments = false;
    delete process.env['YTHRIL_HYBRID_SEARCH'];
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  // 1
  for (const [d, [door_, ask]] of DOORS.entries()) {
    it(`twenty facts saved without waiting are each found by an immediate recall of their text (${door_})`, async () => {
      const missed = [];
      for (let i = 0; i < 20; i++) {
        const tok = `d${d}w${i}quill`;
        const doc = await saveFact(S1, `The entry ${tok} was filed.`);
        const answer = await ask({ space: S1, query: tok, topK: 10, types: ['fact'] });
        assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
        if (!idsOf(answer).includes(doc._id)) missed.push(i);
      }
      assert.deepEqual(missed, [], `${missed.length} of 20 records saved a moment ago were not found by the recall right after their save`);
    });
  }

  // 2
  it('recallGlobal over two spaces finds each of twenty, once, from its own space', async () => {
    const missed = [];
    for (let i = 0; i < 20; i++) {
      const space = i % 2 === 0 ? S1 : S2;
      const tok = `glob${i}heron`;
      const doc = await saveFact(space, `The entry ${tok} was filed.`);
      const answer = await viaMcp({ query: tok, topK: 10, types: ['fact'] });
      assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
      const hits = hitsOf(answer).filter(h => idOf(h) === doc._id);
      if (hits.length !== 1 || hits[0].spaceId !== space) missed.push(`${i}:${hits.length}:${hits[0]?.spaceId}`);
    }
    assert.deepEqual(missed, [], 'each record must come back exactly once, from the space it was saved in');
  });

  // 3
  it('the hit\'s score is the vector score of the text its job will embed, and stays that once the vector is written', async () => {
    const query = 'tamarind gazebo';
    const doc = await saveFact(S1, 'A tamarind gazebo stood by the quay.');
    const expected = score(stubVec(await buildEmbedText(S1, 'fact', doc)), stubVec(query), 'cosine');
    const before = hitsOf(await viaMcp({ space: S1, query, topK: 10, types: ['fact'] })).find(h => idOf(h) === doc._id);
    assert.ok(before, 'the record saved a moment ago is found');
    assert.ok(Math.abs(before.score - expected) < 1e-9, `scored ${before.score}, its measured vector score is ${expected}`);
    assert.equal(await embedStoredRecord(S1, 'fact', doc._id), 'embedded', 'fixture check: the job\'s own embed wrote the vector');
    const after_ = hitsOf(await viaMcp({ space: S1, query, topK: 10, types: ['fact'] })).find(h => idOf(h) === doc._id);
    assert.ok(after_ && scoresAgree(expected, after_.score), `once embedded it scores ${after_?.score}, before ${before.score}: the score jumped`);
  });

  // 4
  it('the records that hold vectors keep their ids, scores and order, and the new record sits at its score', async () => {
    process.env['YTHRIL_HYBRID_SEARCH'] = 'off';
    const query = 'amber ledger';
    const ask = () => viaMcp({ space: S1, query, topK: 40, types: ['fact'] });
    const without = hitsOf(await ask()).map(h => ({ id: idOf(h), score: h.score }));
    assert.ok(without.length >= 30, `fixture check: the thirty indexed seeds are answered (${without.length})`);
    await insertFact(S1, 'q980-ranked', 'amber ledger quokka');
    const withIt = hitsOf(await ask()).map(h => ({ id: idOf(h), score: h.score }));
    assert.deepEqual(withIt.filter(h => h.id !== 'q980-ranked'), without,
      'removing the new record from the answer must leave exactly the answer without it');
    const at = withIt.findIndex(h => h.id === 'q980-ranked');
    assert.ok(at >= 0, 'the record with no vector is in the answer');
    const s = withIt[at].score;
    assert.ok((at === 0 || withIt[at - 1].score >= s) && (at === withIt.length - 1 || withIt[at + 1].score <= s),
      `it sits at ${at} with score ${s}, out of score order`);
  });

  // 5
  it('a suppressed record and a record owed no vector are not returned, and no document embed is sent for them', async () => {
    const sup = await saveFact(S1, 'The marzipan lighthouse is suppressed.', { suppressEmbeddings: true });
    await insertFact(S1, 'q980-claim', 'The marzipan lighthouse is an attributed claim.', { owed: false });
    const before = documentEmbeds().length;
    const ids = idsOf(await viaMcp({ space: S1, query: 'marzipan lighthouse', topK: 10, types: ['fact'] }));
    assert.ok(!ids.includes(sup._id), 'a record suppressed at the record tier came back');
    assert.ok(!ids.includes('q980-claim'), 'a record with no job (owed no vector) came back');
    assert.equal(documentEmbeds().length, before, 'a document embed was sent for a record owed no vector');
  });

  // 6
  it('a filter or tags the record fails keep it out and unembedded; a filter it satisfies finds it; a flagged file row is not returned', async () => {
    const doc = await saveFact(S1, 'The walrus kettle was noted.', { tags: ['kettle-tag'], type: 'note' });
    const before = documentEmbeds().length;
    const q = { space: S1, query: 'walrus kettle', topK: 10, types: ['fact'] };
    assert.ok(!idsOf(await viaMcp({ ...q, filter: { type: 'other' } })).includes(doc._id), 'a filter it fails returned it');
    assert.ok(!idsOf(await viaMcp({ ...q, tags: ['not-its-tag'] })).includes(doc._id), 'tags it lacks returned it');
    assert.equal(documentEmbeds().length, before, 'a record outside the filter was embedded');
    assert.ok(idsOf(await viaMcp({ ...q, filter: { type: 'note' } })).includes(doc._id), 'a filter it satisfies must find it');

    const pos = ++landing;
    const now = new Date().toISOString();
    await door.coll(S1, 'files').insertOne({ _id: 'walrus-gone.md', spaceId: S1, path: 'walrus-gone.md', sizeBytes: 1, tags: [],
      description: 'walrus kettle file', matchedText: 'walrus kettle file', deletedAt: now, seq: pos, pos, posAtSeq: pos, createdAt: now, updatedAt: now });
    await door.coll(S1, 'embed_jobs').insertOne({ _id: 'file:walrus-gone.md', status: 'pending' });
    inserted.push({ space: S1, coll: 'files', id: 'walrus-gone.md', job: 'file:walrus-gone.md' });
    assert.ok(!idsOf(await viaMcp({ space: S1, query: 'walrus kettle', topK: 10, types: ['file'] })).includes('walrus-gone.md'),
      'the audit row of a deleted file came back');
  });

  // 7
  it('a record older than the window is not returned, and a quiet space sends no document embed', async () => {
    await insertFact(S1, 'q980-old', 'The obsolete pagoda.', { updatedAt: new Date(Date.now() - fresh.FRESH_WINDOW_MS - 60_000).toISOString() });
    assert.ok(!idsOf(await viaMcp({ space: S1, query: 'obsolete pagoda', topK: 10, types: ['fact'] })).includes('q980-old'),
      'a record written before the window came back through the fresh scan');
    const before = documentEmbeds().length;
    const answer = await viaMcp({ space: S3, query: 'amber ledger', topK: 10, types: ['fact'] });
    assert.equal(answer.status, 200);
    assert.ok(idsOf(answer).length > 0, 'fixture check: the quiet space answers from its index');
    assert.equal(documentEmbeds().length, before, 'a recall of a quiet space sent a document embed');
  });

  // 8
  it('twenty recalls of one record make one document embed', async () => {
    const doc = await saveFact(S1, 'The vellum zeppelin drifted.');
    const before = documentEmbeds().length;
    for (let i = 0; i < 20; i++) {
      assert.ok(idsOf(await viaMcp({ space: S1, query: 'vellum zeppelin', topK: 10, types: ['fact'] })).includes(doc._id), `recall ${i} found it`);
    }
    assert.equal(documentEmbeds().length - before, 1, 'the record\'s text must be embedded once and kept');
  });

  // 9
  it('an embedder that refuses document inputs leaves the record out, the vector results intact, and counts the failure', async () => {
    const doc = await saveFact(S1, 'The amber obelisk was raised.');
    embedder.state.refuseDocuments = true;
    const failedBefore = await counterValue(registry.recallFreshUnembeddedEmbedFailedTotal);
    const answer = await viaMcp({ space: S1, query: 'amber obelisk', topK: 10, types: ['fact'] });
    assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
    const ids = idsOf(answer);
    assert.ok(!ids.includes(doc._id), 'a record whose embed failed came back with a score it was never given');
    assert.ok(ids.some(id => id.startsWith(`${S1}-seed-`)), 'the indexed records must still be answered');
    assert.equal(await counterValue(registry.recallFreshUnembeddedEmbedFailedTotal), failedBefore + 1, 'the failed embed is counted');
  });

  // 10
  it('with an embed cap of two and five matching candidates, the two with the highest coverage are embedded', async () => {
    const query = 'puffin quasar nebula tundra';
    const texts = ['puffin', 'puffin quasar', 'puffin quasar nebula', 'puffin quasar nebula tundra', 'quasar'];
    for (const [i, t] of texts.entries()) await insertFact(S1, `q980-cap-${i}`, `${t} entry`);
    const qv = stubVec(query);
    const scan = await fresh.scanFreshWrites(`${S1}_facts`, qv, Date.now(), undefined, { query, spaceId: S1, type: 'fact' });
    assert.equal(scan.owed.filter(r => r._id.startsWith('q980-cap-')).length, 5, 'fixture check: all five are owed candidates');
    const before = documentEmbeds().length;
    // No budget given (a caller with none of its own): the embeds still run, unbounded by a clock.
    const out = await fresh.resolveFreshCandidates(S1, 'fact', `${S1}_facts`, scan, qv, { cap: 2 });
    assert.equal(documentEmbeds().length - before, 2, 'the cap is two embeds');
    assert.deepEqual(out.matches.map(m => m._id).sort(), ['q980-cap-2', 'q980-cap-3']);
  });

  // 11
  for (const hybrid of ['off', 'on']) {
    it(`is found with hybrid search ${hybrid}${hybrid === 'on' ? ', carrying its lexical score' : ''}`, async () => {
      if (hybrid === 'off') process.env['YTHRIL_HYBRID_SEARCH'] = 'off';
      const doc = await saveFact(S1, `The saffron hybrid${hybrid} trellis.`);
      const results = await recallMod.recall(S1, `saffron hybrid${hybrid}`, 10, undefined, ['fact']);
      const hit = results.find(r => r._id === doc._id);
      assert.ok(hit, `not found with hybrid ${hybrid}`);
      if (hybrid === 'on') {
        assert.equal(typeof hit.lexicalScore, 'number', 'the text lane\'s hit for the same record carries its lexical score');
        assert.equal(typeof hit.vectorRank, 'number', 'and a vector rank from its measured score');
      }
    });
  }

  // 13
  it('an edge saved without waiting is found by its own words, embedded with its endpoints\' names', async () => {
    for (const name of ['Orinoco Ferryman', 'Basalt Cartographer']) {
      const r = await door.call('save_entity', { space: S1, name, type: 'person', checkDuplicates: false });
      assert.ok(!r.result.isError, r.text.slice(0, 300));
    }
    const from = (await door.coll(S1, 'entities').findOne({ name: 'Orinoco Ferryman' }))._id;
    const to = (await door.coll(S1, 'entities').findOne({ name: 'Basalt Cartographer' }))._id;
    const r = await door.call('save_edge', { space: S1, from, to, label: 'apprentices', description: 'wicker sextant lessons' });
    assert.ok(!r.result.isError, r.text.slice(0, 300));
    const edge = await door.coll(S1, 'edges').findOne({ from, to, label: 'apprentices' });
    assert.ok(edge && !Array.isArray(edge.embedding), 'fixture check: the edge was saved with no vector');
    const answer = await viaMcp({ space: S1, query: 'wicker sextant', topK: 10, types: ['edge'] });
    assert.ok(idsOf(answer).includes(edge._id), 'the edge saved a moment ago is found by its own words');
    const text = await buildEmbedText(S1, 'edge', edge);
    assert.ok(text.includes('Orinoco Ferryman') && text.includes('Basalt Cartographer'), 'fixture check: the job\'s text names the endpoints');
    assert.ok(documentEmbeds().includes(`${DOC}${text}`), 'the text embedded at recall is the job\'s own text, endpoint names included');
  });

  // 14
  it('the race: a candidate whose job ended and whose vector landed after the scan is returned once, scored from its stored vector', async () => {
    const query = 'juniper capstan';
    await insertFact(S1, 'q980-race', 'juniper capstan entry');
    const qv = stubVec(query);
    const scan = await fresh.scanFreshWrites(`${S1}_facts`, qv, Date.now(), undefined, { query, spaceId: S1, type: 'fact' });
    assert.deepEqual(scan.owed.map(r => r._id).filter(id => id === 'q980-race'), ['q980-race'], 'fixture check: owed at scan time');
    // The worker finishes between the scan's read of the record and its read of the jobs: it writes the vector, then deletes the job,
    // so the job read finds none and the candidate reaches the resolver as unowed.
    const stored = stubVec('juniper capstan entry');
    await door.coll(S1, 'facts').updateOne({ _id: 'q980-race' }, { $set: { embedding: stored } });
    await door.coll(S1, 'embed_jobs').deleteOne({ _id: 'fact:q980-race' });
    const raced = scan.owed.filter(r => r._id === 'q980-race');
    const before = documentEmbeds().length;
    const out = await fresh.resolveFreshCandidates(S1, 'fact', `${S1}_facts`, { owed: [], unowed: raced }, qv, { remainingMs: () => 10_000 });
    const hits = out.matches.filter(m => m._id === 'q980-race');
    assert.equal(hits.length, 1, `returned ${hits.length} times`);
    assert.ok(Math.abs(hits[0].score - score(stored, qv, 'cosine')) < 1e-9, 'scored from the stored vector');
    assert.equal(documentEmbeds().length, before, 'no embed for a record that already holds its vector');
  });

  // 15
  it('a record in the text lane and the fresh branch, and in a merge of spaces, appears once in each answer', async () => {
    const doc = await saveFact(S2, 'The cobalt marimba echoed.');
    const single = idsOf(await viaMcp({ space: S2, query: 'cobalt marimba', topK: 10, types: ['fact'] }));
    assert.equal(single.filter(id => id === doc._id).length, 1, `one space: it appears ${single.filter(id => id === doc._id).length} times`);
    const merged = idsOf(await viaMcp({ query: 'cobalt marimba', topK: 10, types: ['fact'] }));
    assert.equal(merged.filter(id => id === doc._id).length, 1, `two spaces: it appears ${merged.filter(id => id === doc._id).length} times`);
  });
});
