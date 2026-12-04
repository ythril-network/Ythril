/**
 * The decision model's card can be tested and verified before the first conversation ingest depends on it (Q-62).
 *
 * The decision model is the one model endpoint that is external by default and needs a key. Before this, the
 * operator had no way to check it: `POST /api/admin/media-config/test-connection` and
 * `POST /api/admin/media-config/verify` both refused the target, so the first sign of a wrong key was a failed
 * conversation ingest.
 *
 * The rules this file holds, each against a loopback stub (nothing leaves the machine; the key is a fake string):
 *
 *  - **Test connection lists only, and sends no key to a host nobody acknowledged.** "Nothing is sent until the host is
 *    acknowledged" (docs/integration-guide/05b-media-embedding.md). Before acknowledgement the probe goes without an
 *    Authorization header and reports the host as answering with the key not checked; after it, the key is sent and a
 *    403 is the credential rejected, as on every other slot.
 *  - **Its external flag is the endpoint's, not a constant.** A loopback endpoint is probed with a plain fetch, as
 *    inference reaches it; a hard-coded `external: true` would call it SSRF-blocked.
 *  - **Verify asks the decision slot and only it.** With the host not acknowledged it answers `unconfigured` and sends
 *    nothing, even when the assist model is consented for conversations: the extractors' fallback to the assist model is
 *    theirs, and a Verify of the decision card that answered from the assist model would be a green pill over an
 *    endpoint nobody tested. Acknowledged, a valid System One answer is `ok` and an invalid one is `failed`.
 *
 * Run: npm run build:server && node --test testing/standalone/the-decision-model-can-be-tested-and-verified.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { stripComments } from './_strip-comments.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-q62-'));
const CONFIG_PATH = path.join(scratch, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;
for (const k of ['DECISION_URL', 'DECISION_MODEL', 'YTHRIL_ALLOW_PRIVATE_DECISION', 'YTHRIL_ALLOW_PRIVATE_MODEL_ENDPOINTS']) delete process.env[k];
const FAKE_KEY = 'fake-decision-key-not-a-secret';
process.env['DECISION_API_KEY'] = FAKE_KEY;

/** What the stub was asked: path, method and the Authorization header of every request. */
const seen = [];
/** What the stub's System One answers: `valid` answers each question with a probability, `invalid` with 7. */
const stub = { answer: 'valid' };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url ?? '', auth: req.headers['authorization'] });
    if ((req.url ?? '').startsWith('/v1/models')) { res.writeHead(403); res.end('{"error":"no key"}'); return; }
    if (req.method === 'POST' && (req.url ?? '').startsWith('/v1/systemone')) {
      const questions = JSON.parse(body || '{}').questions ?? {};
      const answers = Object.fromEntries(Object.keys(questions).map(id => [id, { noul: stub.answer === 'valid' ? 0.93 : 7 }]));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'jev-stub', answers }));
      return;
    }
    res.writeHead(404); res.end();
  });
});

let local, loader, mediaConfig, verify, assistBackend;
const host = () => new URL(local.url).host;
const configure = (decisionModel, extra = {}) => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({
    spaces: [{ id: 'general', label: 'General' }], networks: [], tokens: [], decisionModel, ...extra,
  }, null, 2));
  loader.loadConfig();
};

before(async () => {
  local = await listenOnLoopback(server);
  loader = await import('../../server/dist/config/loader.js');
  mediaConfig = await import('../../server/dist/api/media-config.js');
  verify = await import('../../server/dist/api/model-verify.js');
  ({ assistBackend } = await import('../../server/dist/config/assist-backend.js'));
});
after(() => local.close());
beforeEach(() => { seen.length = 0; stub.answer = 'valid'; });

describe('POST /api/admin/media-config/test-connection takes the decision target', () => {
  it('the route schema accepts decision', () => {
    assert.equal(mediaConfig.TestConnectionSchema.safeParse({ target: 'decision' }).success, true,
      'test-connection refuses the decision target, so the card has nothing to call');
  });

  it('before the host is acknowledged: no key is sent, and a 403 reads as the host answering with the key not checked', async () => {
    configure({ baseUrl: local.url, model: 'jev-latest' });
    assert.equal(typeof mediaConfig.testConnection, 'function', 'media-config exports no testConnection for the route to call');
    const r = await mediaConfig.testConnection('decision');
    assert.equal(r.status, 200, `a loopback decision endpoint is probed, not refused: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.external, false, 'a loopback endpoint is not external: inference reaches it with a plain fetch');
    assert.ok(seen.length > 0, 'the probe asked the stub nothing');
    assert.deepEqual(seen.filter(s => s.auth !== undefined), [], 'the key went to a host nobody acknowledged');
    assert.equal(r.body.reachable, true);
    assert.equal(r.body.keyChecked, false, 'the answer must say the key was not checked');
    assert.notEqual(r.body.verdict, 'auth-rejected', 'a 403 to a request that carried no key says nothing about the key');
  });

  it('after the host is acknowledged: the key is sent, and a 403 is the credential rejected', async () => {
    configure({ baseUrl: local.url, model: 'jev-latest', acknowledgedHost: host() });
    const r = await mediaConfig.testConnection('decision');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(seen.some(s => s.auth === `Bearer ${FAKE_KEY}`), `the acknowledged probe did not present the key: ${JSON.stringify(seen)}`);
    assert.equal(r.body.verdict, 'auth-rejected');
    assert.notEqual(r.body.keyChecked, false);
  });
});

describe('POST /api/admin/media-config/verify takes the decision target', () => {
  it('the route schema accepts decision', () => {
    assert.equal(verify.VerifySchema.safeParse({ target: 'decision' }).success, true,
      'verify refuses the decision target, so the card has nothing to call');
  });

  it('host not acknowledged, assist model consented for conversations: unconfigured, and nothing is sent', async () => {
    configure({ baseUrl: local.url, model: 'jev-latest' }, {
      mediaEmbedding: { documentProcessing: { mode: 'repair', assistModel: { baseUrl: local.url, model: 'assist-stub', acknowledgedHostForConversations: host() } } },
    });
    // The premise: the extractors' own choice WOULD fall back to the assist model here, so a Verify that asked
    // decisionBackend() would send to it.
    assert.ok(assistBackend('conversations'), 'premise: the assist model is consented for conversations');
    const r = await verify.verifyTarget('decision');
    assert.equal(r.outcome, 'unconfigured', `expected unconfigured, got ${JSON.stringify(r)}`);
    assert.deepEqual(seen, [], 'Verify sent a request before the decision host was acknowledged');
  });

  it('acknowledged, a valid System One answer is ok', async () => {
    configure({ baseUrl: local.url, model: 'jev-latest', acknowledgedHost: host() });
    const r = await verify.verifyTarget('decision');
    assert.equal(r.outcome, 'ok', JSON.stringify(r));
    const asked = seen.filter(s => s.method === 'POST' && s.url.startsWith('/v1/systemone'));
    assert.equal(asked.length, 1, `one System One request expected: ${JSON.stringify(seen)}`);
    assert.equal(asked[0].auth, `Bearer ${FAKE_KEY}`, 'the acknowledged call presents the key');
  });

  it('acknowledged, an invalid answer is failed, not ok', async () => {
    configure({ baseUrl: local.url, model: 'jev-latest', acknowledgedHost: host() });
    stub.answer = 'invalid';
    const r = await verify.verifyTarget('decision');
    // The System One stub must have been asked: a `failed` for any other reason (a request that never left) is not this rule.
    assert.equal(seen.filter(s => s.method === 'POST' && s.url.startsWith('/v1/systemone')).length, 1,
      `Verify did not ask the decision endpoint: ${JSON.stringify(r)}`);
    assert.equal(r.outcome, 'failed', `an answer decide marked invalid must fail Verify: ${JSON.stringify(r)}`);
    assert.match(r.detail ?? '', /not a probability|invalid/i, 'the detail names why the answer was refused');
  });

  it('the decision branch never asks decisionBackend(), which falls back to the assist model', () => {
    const src = stripComments(fs.readFileSync('server/src/api/model-verify.ts', 'utf8'));
    assert.match(src, /pickDecisionBackend\(\{\s*decision\b/, 'the decision branch must choose its backend from the decision slot alone');
    assert.doesNotMatch(src, /\bdecisionBackend\(/, 'decisionBackend() answers from the assist model when the decision slot is not consented');
  });
});
