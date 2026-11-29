/**
 * A German query finds a record by its German text (Q-999), against the real store and an embedder that maps a text to its words.
 *
 * ## What this pins
 *
 * A record `{label: 'Chair', 'label@de': 'Stuhl'}` of a type marking `label` as text in several languages, beside distractors that hold
 * vectors in the index: `recall` for `Stuhl` answers it first, on MCP and on `POST /api/recall`, with no `filterPath` (nothing was filtered).
 * The embed text writes every key and value (`label@de Stuhl`), so the German word is in what the vector channel embeds and the text index
 * reads; a unit is folded into its quantity by keys alone (`embed-text-folds-a-unit-by-keys-alone.test.js`).
 *
 * The embedder is an HTTP stub giving a bag-of-words vector, so texts sharing a word are near and texts sharing none are orthogonal; the
 * embed worker is never started, so the saved record is ranked by the fresh-write scan from the text its job would embed.
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/a-german-query-finds-german-text-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { waitUntilServing } from './_vector-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const DIMS = 64;
const S = 'q999de';
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';
const META = { validationMode: 'warn', typeSchemas: { entity: { Thing: { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } } } } } } };

const words = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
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

async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = (Array.isArray(input) ? input : [input]).map(String);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((t, index) => ({ index, embedding: stubVec(t.replace(/^search_(document|query): /, '')) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

let door, embedder, chairId;

describe('a German query finds the record by its German text (Q-999)', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q999german', spaces: [{ id: S, label: S, folders: [], meta: META }] });
    const model = (await import('../../server/dist/config/loader.js')).getEmbeddingConfig().model;
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const distractors = ['table wood', 'lamp light', 'carpet floor', 'window glass'];
    await door.coll(S, 'entities').insertMany(distractors.map((t, i) => ({
      _id: `d${i}`, spaceId: S, name: t, type: 'Thing', tags: [], properties: { label: t }, matchedText: t, embedding: stubVec(t),
      embeddingModel: model, seq: i + 1, pos: i + 1, posAtSeq: i + 1, createdAt: old, updatedAt: old,
    })));
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    await presence.reconcileSpaceSearchIndexes(S, { waitForReady: true });
    await waitUntilServing(door.mongo, `${S}_entities`, `${S}_entities_embedding`, { dims: DIMS, n: distractors.length });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
    const r = await door.call('save_entity', { space: S, name: 'item-7', type: 'Thing', properties: { label: 'Chair', 'label@de': 'Stuhl' } });
    assert.ok(!r.result.isError, r.text);
    chairId = String((await door.coll(S, 'entities').findOne({ name: 'item-7' }))._id);
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  for (const transport of ['mcp', 'rest']) {
    it(`recall "Stuhl" answers the record whose German label is Stuhl first, unfiltered (${transport})`, async () => {
      const r = await door.call('recall', { space: S, query: 'Stuhl', topK: 5, types: ['entity'] }, { transport });
      assert.equal(r.result.isError, undefined, r.text);
      const body = r.structured ?? JSON.parse(r.text);
      assert.equal(String(body.results[0]?.record?._id), chairId, JSON.stringify(body.results.map(x => x.record?.name)));
      assert.equal('filterPath' in body, false);
    });
  }
});
