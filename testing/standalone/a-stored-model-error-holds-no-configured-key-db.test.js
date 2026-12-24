/**
 * The message a failed model call leaves behind holds no configured model key.
 *
 * ## The defect
 *
 * Some model servers repeat the key they were sent when they refuse it. That answer was stored as the reason of the failure, and everyone who
 * may read the space can read the reason. A key was only taken out behind the word `Bearer` or inside a web address.
 *
 * ## The rules held here, at each of the three places that keep such a message
 *
 *  1. No key that the environment or the secrets file holds for a model is in the message: not as it is, not percent-encoded, and not its
 *     beginning where a length limit cut it.
 *  2. The message still says what failed, with the HTTP status.
 *  3. A key is taken out from 8 characters on. A shorter one is a placeholder like `ollama`, and an ordinary word of a message.
 *  4. The password and the key inside a web address are not in the message either.
 *
 * The messages are read where a reader gets them, over REST and over MCP. The model server is a real one on loopback; every key is made up.
 *
 * Needs a MongoDB: `npm run test:up`.
 *
 * Run: node --test testing/standalone/a-stored-model-error-holds-no-configured-key-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openMediaJobDoor } from './_media-job-door.mjs';
import { doorCallers } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const SUITE = 'b487keys';
const SPACE = 'keys';

const madeUp = (slot) => `madeup-${slot}-0123456789`;
/** Every variable that sets a model key. */
const ENV = Object.fromEntries(['VISION', 'STT', 'EMBEDDING', 'RERANK', 'NLI', 'DOC_ASSIST', 'DOC_ASSIST_FALLBACK', 'DECISION']
  .map(slot => [`${slot}_API_KEY`, madeUp(slot.toLowerCase())]));
const NO_SECRETS = { peerTokens: {} };
/** Every model key the secrets file holds; the face model's has no variable. */
const SECRETS = {
  peerTokens: {},
  decisionApiKey: madeUp('s-decision'),
  embedding: { apiKey: madeUp('s-embedding') },
  mediaEmbedding: {
    visionApiKey: madeUp('s-vision'), sttApiKey: madeUp('s-stt'), rerankApiKey: madeUp('s-rerank'), nliApiKey: madeUp('s-nli'),
    docAssistApiKey: madeUp('s-assist'), docAssistFallbackApiKey: madeUp('s-fallback'), faceApiKey: madeUp('s-face'),
  },
};
const SECRET_KEYS = [SECRETS.decisionApiKey, SECRETS.embedding.apiKey, ...Object.values(SECRETS.mediaEmbedding)];

let door, callers, server, local, mods;
/** What the model server answers with 401, given the key it was sent. */
let words = () => '';
/** The key of each request since the last reset. */
let sentKeys = [];

const nonEmpty = (text, where) => {
  assert.ok(typeof text === 'string' && text !== '', `fixture check: ${where} answers no message: ${JSON.stringify(text)}`);
  return text;
};

/** An embed job that fails: its `lastError`, over REST and MCP. */
async function embedJobError() {
  await door.door.coll(SPACE, 'embed_jobs').deleteMany({});
  mods.embedQueue.resetEmbedPendingHint();
  await mods.fact.saveFact(SPACE, 'a fact the model server refuses', [], []);
  assert.equal(await mods.embedWorker.runOneEmbedJob(), true, 'fixture check: no embed job was claimed');
  const read = callers.routeHandler(mods.embedJobs.embedJobsRouter, 'get', '/spaces/:spaceId/embedding-queue/records');
  const rest = await callers.request(read, { params: { spaceId: SPACE } });
  const mcp = await callers.call('list_embed_jobs', { space: SPACE });
  return [
    nonEmpty(rest.body?.jobs?.[0]?.lastError, 'the REST queue'),
    nonEmpty(mcp.structured?.jobs?.[0]?.lastError, 'list_embed_jobs'),
    nonEmpty(mcp.text, 'the text of list_embed_jobs'),
  ];
}

let files = 0;
/** A picture whose job fails for good: `mediaJobError` on its record and `lastError` of its job, over REST and MCP. */
async function fileJobError() {
  await door.door.coll(SPACE, 'media_jobs').deleteMany({});
  const rel = `picture-${++files}.png`;
  // One attempt: the reason reaches the file's record when the last attempt has failed.
  const beforeWorker = () => door.door.coll(SPACE, 'media_jobs').updateOne({ _id: rel }, { $set: { maxAttempts: 1 } });
  await door.runJob({ rel, mime: 'image/png', mediaType: 'image', source: Buffer.from('png-bytes'), beforeWorker, until: ['failed'], timeoutMs: 20_000 });
  const query = { space: SPACE, collection: 'files', path: rel };
  const mcp = await callers.call('filter', query);
  const rest = await callers.call('filter', query, { transport: 'rest' });
  const read = callers.routeHandler(mods.fileMeta.fileMetaRouter, 'get', '/spaces/:spaceId/embedding-queue/media');
  const queue = await callers.request(read, { params: { spaceId: SPACE } });
  return [
    nonEmpty(mcp.structured?.results?.[0]?.mediaJobError, 'filter over MCP'),
    nonEmpty(rest.structured?.results?.[0]?.mediaJobError, 'filter over REST'),
    nonEmpty(queue.body?.failedSample?.[0]?.lastError, 'the media queue'),
  ];
}

/** An ingest run whose decision model fails: its `error`, over REST and MCP. */
async function ingestError() {
  const sessions = [{ date: '2026-01-02', turns: [{ speaker: 'Ada', role: 'person', text: 'Hello.' }] }];
  const parsed = mods.ingest.parseIngestRequest({ kind: 'conversation', conversationId: 'talk', sessions });
  assert.ok(parsed.ok, parsed.error);
  const backend = { kind: 'jev', baseUrl: local.url, model: 'made-up', apiKey: process.env['DECISION_API_KEY'] ?? SECRETS.decisionApiKey };
  // `post` replaces only the guarded fetch, which refuses loopback; the request, the answer and the message are the client's own.
  const extract = () => mods.decide.decide(backend, {}, { asked: { type: 'noul', instructions: 'Is it so?' } }, { post: (url, init) => fetch(url, init) });
  const run = mods.runs.ingestRuns.create(SPACE);
  const ctx = { declared: new Set(), schemaEntries: [], vocabulary: { entityTypes: {}, edgeLabels: {} }, claimType: 'claim', group: [], validationMode: 'off' };
  await mods.ingest.runIngest(run, SPACE, parsed.request, ctx, { extract, write: () => assert.fail('nothing is written') });
  assert.equal(run.phase, 'failed', 'fixture check: the run did not fail');
  const read = callers.routeHandler(mods.ingestDoor.ingestRouter, 'get', '/spaces/:spaceId/ingest/:runId');
  const rest = await callers.request(read, { params: { spaceId: SPACE, runId: run.runId } });
  const mcp = await callers.call('ingest_status', { space: SPACE, runId: run.runId });
  return [
    nonEmpty(rest.body?.error, 'the REST run'),
    nonEmpty(mcp.structured?.error, 'ingest_status'),
    nonEmpty(mcp.text, 'the text of ingest_status'),
  ];
}

const PLACES = [
  ['the lastError of an embed job', 'EMBEDDING_API_KEY', embedJobError],
  ['the mediaJobError of a file and the lastError of its job', 'VISION_API_KEY', fileJobError],
  ['the error of an ingest run', 'DECISION_API_KEY', ingestError],
];

/** The messages `fail` leaves when the model server refuses with `said` (a function of the key it was sent). */
async function messagesAfter(fail, said) {
  words = said;
  sentKeys = [];
  const texts = await fail();
  assert.ok(sentKeys.length > 0, 'fixture check: the model server was not asked');
  for (const t of texts) assert.match(t, /HTTP 401/, 'the message no longer says what failed');
  return texts;
}
const holdsNone = (texts, parts) => {
  for (const t of texts) for (const p of parts) assert.ok(!t.includes(p), `the message shows "${p}": ${t}`);
};

describe('a stored model error holds no configured key (real MongoDB, a model server on loopback)', { skip }, () => {
  before(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const key = String(req.headers['authorization'] ?? '').replace(/^Bearer /, '');
        sentKeys.push(key);
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end(words(key));
      });
    });
    local = await listenOnLoopback(server);
    process.env['EMBEDDING_URL'] = local.url;
    door = await openMediaJobDoor({ suite: SUITE, space: SPACE, visionUrl: local.url });
    door.loader.getConfig().spaces.find(s => s.id === SPACE).meta.suppressEmbeddings = false;
    callers = await doorCallers(SUITE);
    mods = {
      fact: await import('../../server/dist/brain/fact.js'),
      embedQueue: await import('../../server/dist/brain/embed-queue.js'),
      embedWorker: await import('../../server/dist/brain/embed-worker.js'),
      embedJobs: await import('../../server/dist/api/brain/embed-jobs.js'),
      fileMeta: await import('../../server/dist/api/brain/file-meta.js'),
      ingest: await import('../../server/dist/extractor/ingest.js'),
      runs: await import('../../server/dist/extractor/ingest-runs.js'),
      decide: await import('../../server/dist/extractor/decide.js'),
      ingestDoor: await import('../../server/dist/api/brain/ingest.js'),
    };
  });
  after(async () => { await door?.close(); await local?.close(); });
  beforeEach(() => { Object.assign(process.env, ENV); door.loader.saveSecrets(NO_SECRETS); });

  for (const [place, itsVariable, fail] of PLACES) {
    describe(place, () => {
      it('a server that refuses a key and repeats it: the refusal stays, the key does not', async () => {
        const texts = await messagesAfter(fail, key => `Incorrect API key provided: ${key}. Ask for a new one.`);
        assert.equal(sentKeys[0], ENV[itsVariable], 'fixture check: the configured key was not sent');
        for (const t of texts) assert.match(t, /Incorrect API key provided: .* Ask for a new one\./, 'the refusal itself is gone');
        holdsNone(texts, [ENV[itsVariable]]);
      });

      // In twos and threes: a message is cut at 200 characters, and a key past the cut would prove nothing.
      const fromEnv = Object.values(ENV);
      for (const some of [fromEnv.slice(0, 3), fromEnv.slice(3, 6), fromEnv.slice(6)]) {
        it(`keys of the environment: ${some.map(k => k.split('-')[1]).join(', ')}`, async () => {
          holdsNone(await messagesAfter(fail, () => `not ${some.join(' nor ')} today`), some);
        });
      }
      for (const some of [SECRET_KEYS.slice(0, 3), SECRET_KEYS.slice(3, 6), SECRET_KEYS.slice(6)]) {
        it(`keys of the secrets file: ${some.map(k => k.split('-')[2]).join(', ')}`, async () => {
          for (const name of Object.keys(ENV)) delete process.env[name];
          door.loader.saveSecrets(SECRETS);
          holdsNone(await messagesAfter(fail, () => `not ${some.join(' nor ')} today`), some);
        });
      }

      it('a key that a length limit cuts leaves no beginning of itself', async () => {
        // The answer is cut at 200 characters, and a file's whole message at 200 again: the key lies across the one, then the other.
        for (const position of [185, 161]) {
          const texts = await messagesAfter(fail, () => `${'x'.repeat(position - 1)} ${ENV['STT_API_KEY']} is revoked`);
          holdsNone(texts, [ENV['STT_API_KEY'].slice(0, 8)]);
        }
      });

      it('a key with special characters goes, as it is and percent-encoded', async () => {
        const key = 'madeup+special/0123456789==';
        const encoded = encodeURIComponent(key);
        process.env['STT_API_KEY'] = key;
        holdsNone(await messagesAfter(fail, () => `not ${key} nor ${encoded} today`), [key.slice(0, 8), encoded.slice(0, 8)]);
      });

      it('a key of 8 characters goes; one of 7 stays, and so does a placeholder', async () => {
        Object.assign(process.env, { STT_API_KEY: 'eightabc', NLI_API_KEY: 'sevenab', RERANK_API_KEY: 'ollama' });
        const texts = await messagesAfter(fail, () => 'the ollama runner knows sevenab but not eightabc today');
        for (const t of texts) assert.match(t, /the ollama runner knows sevenab but not .* today/);
        holdsNone(texts, ['eightabc']);
      });

      it('the password and the key inside a web address are gone', async () => {
        const said = 'see http://someone:madeup-password@model.example.com/v1?key=madeup-in-query today';
        holdsNone(await messagesAfter(fail, () => said), ['madeup-password', 'madeup-in-query']);
      });
    });
  }
});
