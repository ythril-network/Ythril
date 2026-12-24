/**
 * The message a failed model call leaves behind holds no configured model key.
 *
 * ## The defect
 *
 * A model server can repeat the key it was sent when it refuses it. That answer was stored as the reason of the failure, and everyone who may
 * read the space can read the reason. The embedder's was also the answer to a search and to a write that waits for its embedding. A key was
 * only taken out behind the word `Bearer` or inside a web address, and in those two answers not even there.
 *
 * ## The rules held here, at each place that keeps or answers such a message
 *
 *  1. No key that the environment or the secrets file holds for a model is in the message: not as it is, not percent-encoded, not as JSON
 *     writes it, not in part behind the word `Bearer`, and not its beginning where a length limit cut it.
 *  2. The message still says what failed, with the HTTP status.
 *  3. A key is taken out from 8 characters on. A shorter one is a placeholder like `ollama`, and an ordinary word of a message.
 *  4. The password and the key inside a web address are not in the message either.
 *  5. An answer that is no JSON is called that. Up to 200 characters it is quoted whole, by the rules above; the parser's own message, which
 *     quotes a piece of it, is left out. A busy server's words in it still make an embedding job wait.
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
/** What the model server answers, given the key it was sent, and with which status. */
let words = () => '';
let status = 401;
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

/** What `tool` answers over MCP and over REST while the embedder refuses: its text and, behind it, its structured half. */
async function refusedCall(tool, args) {
  const texts = [];
  for (const transport of ['mcp', 'rest']) {
    const answer = await callers.call(tool, { space: SPACE, ...args }, { transport });
    assert.equal(answer.result.isError, true, `fixture check: ${tool} over ${transport} did not fail`);
    texts.push(nonEmpty(answer.text, `${tool} over ${transport}`) + JSON.stringify(answer.structured ?? {}));
  }
  return texts;
}

const PLACES = [
  ['the answer to a search', 'EMBEDDING_API_KEY', () => refusedCall('recall', { query: 'what the model server refuses' })],
  ['the answer to a write that waits for its embedding', 'EMBEDDING_API_KEY', () => refusedCall('save_fact', { fact: 'a fact that waits', waitForEmbedding: true })],
  ['the lastError of an embed job', 'EMBEDDING_API_KEY', embedJobError],
  ['the mediaJobError of a file and the lastError of its job', 'VISION_API_KEY', fileJobError],
  // The decision client reads an answer with status 200 as an answer, whatever it holds.
  ['the error of an ingest run', 'DECISION_API_KEY', ingestError, false],
];

/** The messages `fail` leaves when the model server answers `said` (a function of the key it was sent), as a refusal unless `as` is 200. */
async function messagesAfter(fail, said, as = 401) {
  words = said;
  status = as;
  sentKeys = [];
  const texts = await fail();
  assert.ok(sentKeys.length > 0, 'fixture check: the model server was not asked');
  if (as === 401) for (const t of texts) assert.match(t, /HTTP 401/, 'the message no longer says what failed');
  return texts;
}
const holdsNone = (texts, parts) => {
  for (const t of texts) for (const p of parts) assert.ok(!t.includes(p), `the message shows "${p}": ${t}`);
};
/** None of `parts`, and the mark of a key in their place: a message that lost the server's words would hold no key either. */
const keyIsMarked = (texts, parts) => {
  holdsNone(texts, parts);
  for (const t of texts) assert.ok(t.includes('[key]'), `the message has no mark where the key was: ${t}`);
};

describe('a stored model error holds no configured key (real MongoDB, a model server on loopback)', { skip }, () => {
  before(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const key = String(req.headers['authorization'] ?? '').replace(/^Bearer /, '');
        sentKeys.push(key);
        res.writeHead(status, { 'Content-Type': status === 200 ? 'application/json' : 'text/plain' });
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

  for (const [place, itsVariable, fail, readsAnErrorFrom200 = true] of PLACES) {
    /** A place that answers the caller; a broken answer of the model server is a fault of ours there, said in one fixed sentence. */
    const isAnAnswer = place.startsWith('the answer');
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
          keyIsMarked(await messagesAfter(fail, () => `not ${some.join(' nor ')} today`), some);
        });
      }
      for (const some of [SECRET_KEYS.slice(0, 3), SECRET_KEYS.slice(3, 6), SECRET_KEYS.slice(6)]) {
        it(`keys of the secrets file: ${some.map(k => k.split('-')[2]).join(', ')}`, async () => {
          for (const name of Object.keys(ENV)) delete process.env[name];
          door.loader.saveSecrets(SECRETS);
          keyIsMarked(await messagesAfter(fail, () => `not ${some.join(' nor ')} today`), some);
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
        keyIsMarked(await messagesAfter(fail, () => `not ${key} nor ${encoded} today`), ['madeup', 'special', '0123']);
      });

      it('a key with special characters goes behind the word Bearer too, with nothing of it left', async () => {
        const key = 'madeup+special/0123456789==';
        process.env['STT_API_KEY'] = key;
        keyIsMarked(await messagesAfter(fail, () => `bad header Bearer ${key} today`), ['madeup', 'special', '0123']);
      });

      it('a key goes in the ways JSON may write it', async () => {
        const key = 'madeup/special&0123"56789';
        process.env['STT_API_KEY'] = key;
        const written = ['madeup\\/special&0123\\"56789', 'madeup/special\\u00260123\\u002256789'];
        for (const w of written) assert.equal(JSON.parse(`"${w}"`), key, 'fixture check: not the key');
        keyIsMarked(await messagesAfter(fail, () => `{"error":"not ${written[0]} nor ${written[1]} today"}`), ['madeup', 'special', '0123', '56789']);
      });

      if (readsAnErrorFrom200) it('a key in the error of an answer with status 200 goes', async () => {
        const key = 'madeup+special/0123456789==';
        process.env['STT_API_KEY'] = key;
        for (const error of [`bad header Bearer ${key} today`, { message: `not ${key} today` }, { detail: `not ${key} today` }]) {
          const texts = await messagesAfter(fail, () => JSON.stringify({ error }), 200);
          keyIsMarked(texts, ['madeup', 'special', '0123']);
          for (const t of texts) assert.match(t, /today/, 'the words of the error are gone');
        }
      });

      it('a key that the server itself cut or masked leaves no beginning of itself', async () => {
        const begun = ENV['STT_API_KEY'].slice(0, 13);
        for (const mark of ['…', '...', '***']) {
          keyIsMarked(await messagesAfter(fail, () => `not ${begun}${mark} today`), ['madeup']);
        }
      });

      it('a cut key in a JSON refusal goes, whatever follows the cut', async () => {
        const begun = ENV['STT_API_KEY'].slice(0, 13);
        for (const after of ['"', '\\"', '\\u2026"', '..."', '\\n"', ' (truncated)"', '[...]"', '••••"', 'xxxx"', '😀"', ' again"']) {
          keyIsMarked(await messagesAfter(fail, () => `{"error":{"message":"not ${begun}${after}}}`), ['madeup']);
        }
      });

      it('of two keys that begin alike, neither leaves a rest, whole or cut', async () => {
        const [one, other] = ['madeup-same-Ab3dEf6hIj9kLm2n', 'madeup-same-Ab3dQQQQwwww1234'];
        for (const [stt, nli] of [[one, other], [other, one]]) {
          Object.assign(process.env, { STT_API_KEY: stt, NLI_API_KEY: nli });
          const said = `not ${one} nor ${other} nor ${other.slice(0, 20)}" nor ${one}${other}, nor ${one.slice(0, 17)}${other} today`;
          keyIsMarked(await messagesAfter(fail, () => said), ['madeup', 'Ab3d', 'QQQQ', 'wwww', 'Ef6h', 'kLm2']);
        }
      });

      it('a key of 4000 characters goes, whole and cut, and the message stays', async () => {
        const key = `madeup-${Array.from({ length: 999 }, (_, i) => (i + 1000).toString(36).padStart(4, 'q')).join('')}`.slice(0, 4000);
        process.env['STT_API_KEY'] = key;
        for (const said of [key, key.slice(0, 2000)]) {
          const texts = await messagesAfter(fail, () => `{"error":"not ${said}"} today`);
          keyIsMarked(texts, ['madeup', key.slice(20, 28), key.slice(1000, 1008)]);
          for (const t of texts) assert.match(t, /today/, 'the words after the key are gone');
        }
      });

      it('an answer that is no JSON: a key in it is gone, whole or cut, and the parser\'s own message is left out', async () => {
        const key = ENV[itsVariable];
        assert.throws(() => JSON.parse(`{"error": ${key} }`), /madeup/, 'fixture check: the parser quotes no piece of the key');
        for (const broken of [`{"error": ${key} }`, `{"error": ${key.slice(0, 13)}... }`, `{"error": ${key.slice(0, 13)}… }`, `{"error": ${key.slice(0, 13)}`]) {
          const texts = await messagesAfter(fail, () => broken, 200);
          if (isAnAnswer) holdsNone(texts, ['madeup']); else keyIsMarked(texts, ['madeup']);
          for (const t of texts) assert.match(t, isAnAnswer ? /Internal server error/ : /is not valid JSON/, 'the message does not say what failed');
        }
      });

      if (!isAnAnswer) it('an answer that is no JSON is quoted whole up to 200 characters, and not at all from 201 on', async () => {
        const broken = (length) => `zebra ${ENV[itsVariable]} `.padEnd(length, 'x');
        for (const t of await messagesAfter(fail, () => broken(200), 200)) assert.match(t, /is not valid JSON: zebra \[key\]/);
        const texts = await messagesAfter(fail, () => broken(201), 200);
        holdsNone(texts, ['zebra', 'madeup']);
        for (const t of texts) assert.match(t, /is not valid JSON/);
      });

      it('a key of 8 characters goes; one of 7 stays, and so does a placeholder', async () => {
        Object.assign(process.env, { STT_API_KEY: 'eightabc', NLI_API_KEY: 'sevenab', RERANK_API_KEY: 'ollama' });
        const texts = await messagesAfter(fail, () => 'the ollama runner knows sevenab but not eightabc today');
        for (const t of texts) assert.match(t, /the ollama runner knows sevenab but not .* today/);
        holdsNone(texts, ['eightabc']);
      });

      it('a key inside a longer word goes, and so does each repetition of a key', async () => {
        const key = ENV['STT_API_KEY'];
        const texts = await messagesAfter(fail, () => `token=${key}xyz, then ${key} and "${key}" today`);
        for (const t of texts) assert.match(t, /token=.*xyz, then .* and ".*" today/, 'more than the key is gone');
        holdsNone(texts, [key.slice(0, 8)]);
      });

      it('an empty key and one of spaces change nothing', async () => {
        const empty = Object.fromEntries(Object.keys(ENV).map((name) => [name, '']));
        Object.assign(process.env, empty, { STT_API_KEY: '          ', NLI_API_KEY: 'a' });
        const said = 'a plain   answer          with gaps';
        for (const t of await messagesAfter(fail, () => said)) assert.ok(t.includes(said), `changed: ${t}`);
      });

      it('the password and the key inside a web address are gone', async () => {
        const said = 'see http://someone:madeup-password@model.example.com/v1?key=madeup-in-query today';
        const texts = await messagesAfter(fail, () => said);
        holdsNone(texts, ['madeup-password', 'madeup-in-query']);
        for (const t of texts) assert.match(t, /see .* today/, 'more than the address is gone');
      });
    });
  }

  // The queue tells "wait" from "give up" by the words of the message, so a message in our words has to keep those of a busy server.
  for (const [said, attempts, what] of [
    ['Service Unavailable', 0, 'a short answer of a busy server with status 200 makes the job wait and gives its attempt back'],
    ['Service Unavailable '.padEnd(201, 'x'), 1, 'the same words in an answer of 201 characters are not quoted, and the attempt is spent'],
  ]) {
    it(what, async () => {
      await messagesAfter(embedJobError, () => said, 200);
      const job = await door.door.coll(SPACE, 'embed_jobs').findOne({});
      assert.equal(job.status, 'pending');
      assert.equal(job.attempts, attempts);
    });
  }
});
