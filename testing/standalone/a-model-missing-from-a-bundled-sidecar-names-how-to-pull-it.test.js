/**
 * When the bundled ollama or whisper container cannot serve a model, the error and the pipeline status name the pull
 * list in .env and the command that fetches it.
 *
 * Prevents: an operator told to do what is impossible, or told nothing. Since bundle-396 the bundled sidecars run
 * offline from a model volume a one-shot job fills (`ollama-models`, `whisper-models`). Ollama's own 404 still says
 * "try pulling it first", which cannot work inside a read-only, offline container, and whisper answers a missing
 * model offline with a bare `500 Internal Server Error` (measured 2026-12-02, upgrade-probe step 6). A model an admin
 * picks in Settings is fetched only once it is in OLLAMA_PULL_MODELS / WHISPER_PULL_MODELS and the job reran.
 *
 * The hint is for the compose service names only (`ollama`, `whisper`): an endpoint anywhere else is a server the
 * operator runs, which may pull on its own, so it gets no hint. The pipeline status keeps its state (`ok`), as its
 * recorded rationale for unlisted models asks; only its detail names the fix.
 *
 * Run: node --test testing/standalone/a-model-missing-from-a-bundled-sidecar-names-how-to-pull-it.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';

const { bundledPullHint, modelErrorText } = await import('../../server/dist/files/media/bundled-pull-hint.js');
const { classifyStage } = await import('../../server/dist/api/pipeline-status.js');

describe('a model missing from a bundled sidecar names how to pull it', () => {
  it('names the knob and the job for each bundled sidecar, and nothing for any other host', () => {
    const ollama = bundledPullHint('http://ollama:11434', 'llava');
    assert.match(ollama, /llava/);
    assert.match(ollama, /OLLAMA_PULL_MODELS/);
    assert.match(ollama, /docker compose up ollama-models/);
    const whisper = bundledPullHint('http://whisper:8000/', 'small');
    assert.match(whisper, /WHISPER_PULL_MODELS/);
    assert.match(whisper, /docker compose up whisper-models/);
    for (const other of ['http://ollama.example.com:11434', 'http://whisper.ythril.svc.cluster.local:8000', 'https://api.openai.com/v1', 'not a url']) {
      assert.equal(bundledPullHint(other, 'x'), null, other);
    }
  });

  it('the provider error carries the hint on the answers a missing model gets, and only those', () => {
    assert.match(modelErrorText('Ollama vision', 'http://ollama:11434', 'llava', 404, 'model "llava" not found, try pulling it first'), /OLLAMA_PULL_MODELS/);
    assert.match(modelErrorText('Whisper', 'http://whisper:8000', 'small', 500, 'Internal Server Error'), /WHISPER_PULL_MODELS/);
    assert.doesNotMatch(modelErrorText('Whisper', 'http://whisper:8000', 'small', 401, 'nope'), /PULL_MODELS/);
    assert.equal(modelErrorText('Whisper', 'https://api.openai.com/v1', 'whisper-1', 500, 'boom'), 'Whisper HTTP 500: boom');
  });

  it('the shared chat call (document VLM, verify, assist) hints on both of its HTTP error paths', async () => {
    const { chatOnce } = await import('../../server/dist/util/model-chat.js');
    const fail = (message, status) => Object.assign(new Error(message), { status });
    const answer404 = async () => new Response('model "llava" not found, try pulling it first', { status: 404 });
    const endpoint = { wire: 'ollama', baseUrl: 'http://ollama:11434', model: 'llava' };
    const req = { turns: [{ role: 'user', content: 'hi' }], maxTokens: 8 };
    for (const transport of [{ post: answer404 }, { post: answer404, sleep: async () => {} }]) {
      await assert.rejects(chatOnce(endpoint, req, transport, fail), (e) => /OLLAMA_PULL_MODELS/.test(e.message) && e.status === 404,
        `the ${transport.sleep ? 'retrying' : 'single'} path dropped the hint`);
    }
    await assert.rejects(chatOnce({ ...endpoint, baseUrl: 'http://gpu-box:11434' }, req, { post: answer404 }, fail), (e) => !/PULL_MODELS/.test(e.message));
  });

  it('both providers build their HTTP error through it', () => {
    const src = readFileSync(join(REPO_ROOT, 'server/src/files/media/providers.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const label of ['Ollama vision', 'Whisper']) {
      assert.match(src, new RegExp(`modelErrorText\\(\\s*'${label}'`), `the ${label} provider does not build its HTTP error with modelErrorText`);
      assert.doesNotMatch(src, new RegExp(`\`${label} HTTP \\$\\{res\\.status\\}`), `the ${label} provider still writes its own HTTP error`);
    }
  });

  it('the pipeline status keeps a bundled unlisted model ok and names the fix in its detail', () => {
    const stage = (over = {}) => ({ key: 'vision', label: 'Vision', wire: 'ollama', model: 'llava', baseUrl: 'http://ollama:11434', external: false, ...over });
    const listedOther = { reachable: true, verdict: 'listed', models: ['moondream:latest'], latencyMs: 3 };
    const empty = { reachable: true, verdict: 'listed', models: [], latencyMs: 3 };
    for (const res of [listedOther, empty]) {
      const r = classifyStage(stage(), res);
      assert.equal(r.state, 'ok');
      assert.match(r.detail ?? '', /OLLAMA_PULL_MODELS/, JSON.stringify(res));
    }
    const elsewhere = classifyStage(stage({ baseUrl: 'http://gpu-box:11434' }), listedOther);
    assert.doesNotMatch(elsewhere.detail ?? '', /PULL_MODELS/, 'a server the operator runs elsewhere gets no compose hint');
  });
});
